package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"math"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

func (s *Server) ensureUserAdminSchema(ctx context.Context) error {
	_, err := s.db.Exec(ctx, `
		ALTER TABLE users
			ADD COLUMN IF NOT EXISTS llm_enabled BOOLEAN NOT NULL DEFAULT TRUE,
			ADD COLUMN IF NOT EXISTS llm_disabled_reason TEXT NOT NULL DEFAULT '',
			ADD COLUMN IF NOT EXISTS llm_updated_at TIMESTAMPTZ,
			ADD COLUMN IF NOT EXISTS llm_banned_until TIMESTAMPTZ,
			ADD COLUMN IF NOT EXISTS llm_ban_reason TEXT NOT NULL DEFAULT '';

		CREATE TABLE IF NOT EXISTS user_security_events (
			id BIGSERIAL PRIMARY KEY,
			user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			event_type TEXT NOT NULL,
			detail TEXT NOT NULL DEFAULT '',
			input_snippet TEXT NOT NULL DEFAULT '',
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		);

		CREATE INDEX IF NOT EXISTS idx_user_security_events_user_created
			ON user_security_events (user_id, created_at DESC);

		CREATE INDEX IF NOT EXISTS idx_llm_traces_user_started
			ON llm_traces (user_id, started_at DESC);

		DROP TABLE IF EXISTS service_logs CASCADE;

		INSERT INTO schema_migrations (version) VALUES
			('006_user_llm_access'),
			('007_drop_service_logs'),
			('008_ai_security_bans')
		ON CONFLICT (version) DO NOTHING;
	`)
	return err
}

func envIntDefault(key string, fallback int) int {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback
	}
	n, err := strconv.Atoi(v)
	if err != nil || n <= 0 {
		return fallback
	}
	return n
}

func parseLimitOffset(r *http.Request, defaultLimit, maxLimit int) (int, int) {
	limit := defaultLimit
	if lq := strings.TrimSpace(r.URL.Query().Get("limit")); lq != "" {
		if n, err := strconv.Atoi(lq); err == nil && n > 0 {
			if n > maxLimit {
				n = maxLimit
			}
			limit = n
		}
	}
	offset := 0
	if oq := strings.TrimSpace(r.URL.Query().Get("offset")); oq != "" {
		if n, err := strconv.Atoi(oq); err == nil && n >= 0 {
			offset = n
		}
	}
	return limit, offset
}

// ---- Internal LLM Access Check (called by ai-orchestrator) ----

func (s *Server) handleInternalUserLLMAccess(w http.ResponseWriter, r *http.Request) {
	userID := strings.TrimSpace(r.PathValue("id"))
	if userID == "" {
		writeJSON(w, http.StatusOK, map[string]any{
			"user_id":        "",
			"llm_enabled":    true,
			"reason":         "",
			"is_temp_banned": false,
			"banned_until":   nil,
			"ban_reason":     "",
		})
		return
	}

	var enabled bool
	var reason string
	var bannedUntil *time.Time
	var banReason string
	err := s.db.QueryRow(r.Context(), `
		SELECT llm_enabled, llm_disabled_reason, llm_banned_until, llm_ban_reason
		FROM users
		WHERE id = $1::uuid
	`, userID).Scan(&enabled, &reason, &bannedUntil, &banReason)
	if err != nil {
		if err != pgx.ErrNoRows {
			log.Printf("llm-access lookup warning for user %q: %v", userID, err)
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"user_id":        userID,
			"llm_enabled":    true,
			"reason":         "",
			"is_temp_banned": false,
			"banned_until":   nil,
			"ban_reason":     "",
		})
		return
	}

	isTempBanned := bannedUntil != nil && bannedUntil.After(time.Now())
	respBannedUntil := any(nil)
	respBanReason := ""
	if isTempBanned {
		respBannedUntil = bannedUntil.UTC().Format(time.RFC3339)
		respBanReason = banReason
	}

	ent, _ := s.computeEntitlement(r.Context(), userID)

	writeJSON(w, http.StatusOK, map[string]any{
		"user_id":        userID,
		"llm_enabled":    enabled,
		"reason":         reason,
		"is_temp_banned": isTempBanned,
		"banned_until":   respBannedUntil,
		"ban_reason":     respBanReason,
		"is_pro":         ent.IsPro,
		"plan_source":    ent.Source,
		"plan_status":    ent.Status,
	})
}

// ---- Internal Security Strike & Auto Temp-Ban (called by ai-orchestrator) ----

func (s *Server) handleInternalRecordSecurityStrike(w http.ResponseWriter, r *http.Request) {
	userID := strings.TrimSpace(r.PathValue("id"))
	if userID == "" {
		writeError(w, http.StatusBadRequest, "missing user id")
		return
	}

	var req struct {
		EventType    string `json:"event_type"`
		Detail       string `json:"detail"`
		InputSnippet string `json:"input_snippet"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}

	eventType := strings.TrimSpace(req.EventType)
	if eventType == "" {
		eventType = "jailbreak"
	}
	detail := strings.TrimSpace(req.Detail)
	snippet := strings.TrimSpace(req.InputSnippet)
	if len(snippet) > 500 {
		snippet = snippet[:500]
	}

	ctx := r.Context()
	if _, err := s.db.Exec(ctx, `
		INSERT INTO user_security_events (user_id, event_type, detail, input_snippet)
		VALUES ($1::uuid, $2, $3, $4)
	`, userID, eventType, detail, snippet); err != nil {
		log.Printf("record security strike error for user %q: %v", userID, err)
		writeError(w, http.StatusInternalServerError, "failed to record security strike")
		return
	}

	windowMinutes := envIntDefault("SECURITY_STRIKE_WINDOW_MINUTES", 60)
	threshold := envIntDefault("SECURITY_STRIKE_THRESHOLD", 3)
	baseBanHours := envIntDefault("SECURITY_BAN_HOURS", 24)
	repeatBanHours := envIntDefault("SECURITY_REPEAT_BAN_HOURS", 72)

	var strikesInWindow, strikes7d int
	_ = s.db.QueryRow(ctx, `
		SELECT
			COUNT(*) FILTER (WHERE created_at >= NOW() - ($2 * INTERVAL '1 minute'))::int,
			COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '7 days')::int
		FROM user_security_events
		WHERE user_id = $1::uuid
	`, userID, windowMinutes).Scan(&strikesInWindow, &strikes7d)

	banned := false
	banHours := 0
	var bannedUntil *time.Time

	if strikesInWindow >= threshold {
		banHours = baseBanHours
		if strikes7d >= threshold*2 {
			banHours = repeatBanHours
		}
		banReason := fmt.Sprintf("Автоматическая блокировка на %d ч: повторные попытки обхода ограничений ИИ (%d за %d мин)", banHours, strikesInWindow, windowMinutes)

		var until time.Time
		if err := s.db.QueryRow(ctx, `
			UPDATE users
			SET llm_banned_until = GREATEST(COALESCE(llm_banned_until, NOW()), NOW() + ($2 * INTERVAL '1 hour')),
			    llm_ban_reason = $3,
			    llm_updated_at = NOW()
			WHERE id = $1::uuid
			RETURNING llm_banned_until
		`, userID, banHours, banReason).Scan(&until); err == nil {
			banned = true
			bannedUntil = &until
			log.Printf("AUTO TEMP-BAN applied for user %s: hours=%d strikes=%d/%dmin (7d=%d) until=%s",
				userID, banHours, strikesInWindow, windowMinutes, strikes7d, until.UTC().Format(time.RFC3339))
		} else {
			log.Printf("failed to apply temp ban for user %s: %v", userID, err)
		}
	}

	resp := map[string]any{
		"recorded":          true,
		"strikes_in_window": strikesInWindow,
		"strikes_7d":        strikes7d,
		"threshold":         threshold,
		"window_minutes":    windowMinutes,
		"banned":            banned,
		"ban_hours":         banHours,
		"banned_until":      nil,
	}
	if bannedUntil != nil {
		resp["banned_until"] = bannedUntil.UTC().Format(time.RFC3339)
	}
	writeJSON(w, http.StatusOK, resp)
}

// ---- Global Lightweight Summary for Sidebar Badges: GET /api/admin/summary ----

func (s *Server) handleAdminSummary(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()

	var tracesTotal, errorTraces24h int
	_ = s.db.QueryRow(ctx, `
		SELECT
			COUNT(*),
			COUNT(*) FILTER (WHERE started_at >= NOW() - INTERVAL '24 hours' AND status = 'error')
		FROM llm_traces
	`).Scan(&tracesTotal, &errorTraces24h)

	var totalUsers, llmDisabledUsers int
	_ = s.db.QueryRow(ctx, `
		SELECT
			COUNT(*),
			COUNT(*) FILTER (WHERE llm_enabled = FALSE OR (llm_banned_until IS NOT NULL AND llm_banned_until > NOW()))
		FROM users
	`).Scan(&totalUsers, &llmDisabledUsers)

	var activeGiftCodes int
	_ = s.db.QueryRow(ctx, `
		SELECT COUNT(*) FROM gift_codes
		WHERE is_revoked = FALSE AND used_count < max_uses AND (expires_at IS NULL OR expires_at > NOW())
	`).Scan(&activeGiftCodes)

	writeJSON(w, http.StatusOK, map[string]any{
		"traces_total":       tracesTotal,
		"error_traces_24h":   errorTraces24h,
		"total_users":        totalUsers,
		"llm_disabled_users": llmDisabledUsers,
		"active_gift_codes":  activeGiftCodes,
	})
}

// ---- Server-Side Trace Stats (filtered): GET /api/admin/traces/stats ----

func (s *Server) handleAdminTraceStats(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	statusFilter := strings.TrimSpace(r.URL.Query().Get("status"))
	searchQ := strings.TrimSpace(r.URL.Query().Get("q"))
	userIDFilter := strings.TrimSpace(r.URL.Query().Get("user_id"))

	var total, doneCnt, procCnt, clarifyCnt, errCnt int
	var avgMs, p95Ms float64
	err := s.db.QueryRow(ctx, `
		SELECT
			COUNT(*),
			COUNT(*) FILTER (WHERE status = 'done'),
			COUNT(*) FILTER (WHERE status = 'processing'),
			COUNT(*) FILTER (WHERE status = 'clarify'),
			COUNT(*) FILTER (WHERE status = 'error'),
			COALESCE(AVG(total_duration_ms) FILTER (WHERE total_duration_ms > 0), 0),
			COALESCE(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY total_duration_ms) FILTER (WHERE total_duration_ms > 0), 0)
		FROM llm_traces
		WHERE ($1 = '' OR status = $1)
		  AND ($2 = '' OR transcript ILIKE '%' || $2 || '%' OR username ILIKE '%' || $2 || '%' OR job_id ILIKE '%' || $2 || '%')
		  AND ($3 = '' OR user_id = $3)
	`, statusFilter, searchQ, userIDFilter).Scan(&total, &doneCnt, &procCnt, &clarifyCnt, &errCnt, &avgMs, &p95Ms)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to compute trace stats")
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"total":           total,
		"done":            doneCnt,
		"processing":      procCnt,
		"clarify":         clarifyCnt,
		"error":           errCnt,
		"avg_duration_ms": int(math.Round(avgMs)),
		"p95_duration_ms": int(math.Round(p95Ms)),
	})
}

// ---- Server-Side User Stats: GET /api/admin/users/stats ----

func (s *Server) handleAdminUserStats(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	var totalUsers, llmEnabledCnt, llmDisabledCnt, active24h, active7d int
	_ = s.db.QueryRow(ctx, `
		SELECT
			COUNT(*),
			COUNT(*) FILTER (WHERE llm_enabled = TRUE AND (llm_banned_until IS NULL OR llm_banned_until <= NOW())),
			COUNT(*) FILTER (WHERE llm_enabled = FALSE OR (llm_banned_until IS NOT NULL AND llm_banned_until > NOW()))
		FROM users
	`).Scan(&totalUsers, &llmEnabledCnt, &llmDisabledCnt)

	_ = s.db.QueryRow(ctx, `
		SELECT
			COUNT(DISTINCT user_id) FILTER (WHERE started_at >= NOW() - INTERVAL '24 hours'),
			COUNT(DISTINCT user_id) FILTER (WHERE started_at >= NOW() - INTERVAL '7 days')
		FROM llm_traces
		WHERE user_id <> ''
	`).Scan(&active24h, &active7d)

	writeJSON(w, http.StatusOK, map[string]int{
		"total_users":        totalUsers,
		"llm_enabled_count":  llmEnabledCnt,
		"llm_disabled_count": llmDisabledCnt,
		"active_24h":         active24h,
		"active_7d":          active7d,
	})
}

// ---- Users Management Endpoints ----

type AdminUserItem struct {
	ID                 string     `json:"id"`
	Username           string     `json:"username"`
	Email              string     `json:"email"`
	Name               string     `json:"name"`
	CreatedAt          time.Time  `json:"created_at"`
	LLMEnabled         bool       `json:"llm_enabled"`
	LLMDisabledReason  string     `json:"llm_disabled_reason"`
	LLMUpdatedAt       *time.Time `json:"llm_updated_at,omitempty"`
	LLMBannedUntil     *time.Time `json:"llm_banned_until,omitempty"`
	LLMBanReason       string     `json:"llm_ban_reason"`
	SecurityStrikes24h int        `json:"security_strikes_24h"`

	// Subscription & Entitlements
	IsPro           bool       `json:"is_pro"`
	PlanSource      string     `json:"plan_source"` // admin | subscription | gift | none
	PlanStatus      string     `json:"plan_status"` // lifetime | trialing | active | gift | free
	PlanProvider    string     `json:"plan_provider"`
	PlanEndsAt      *time.Time `json:"plan_ends_at,omitempty"`
	PlanIsLifetime  bool       `json:"plan_is_lifetime"`
	HasActiveStripe bool       `json:"has_active_stripe"`

	// Profile
	Age             int     `json:"age"`
	HeightCm        float64 `json:"height_cm"`
	WeightKg        float64 `json:"weight_kg"`
	Sex             string  `json:"sex"`
	ActivityLevel   string  `json:"activity_level"`
	GoalDeficitKcal int     `json:"goal_deficit_kcal"`
	Timezone        string  `json:"timezone"`

	// Usage stats
	MealsCount       int        `json:"meals_count"`
	WorkoutsCount    int        `json:"workouts_count"`
	LLMTotalRequests int        `json:"llm_total_requests"`
	LLMDoneRequests  int        `json:"llm_done_requests"`
	LLMErrorRequests int        `json:"llm_error_requests"`
	LLMAvgDurationMs int        `json:"llm_avg_duration_ms"`
	ActiveSessions   int        `json:"active_sessions"`
	LastLLMAt        *time.Time `json:"last_llm_at,omitempty"`
	LastMealAt       *time.Time `json:"last_meal_at,omitempty"`
	LastActiveAt     *time.Time `json:"last_active_at,omitempty"`
}

func (s *Server) handleAdminListUsers(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if s.billing != nil {
		_ = s.billing.SyncExpiredSubscriptions(ctx)
	}
	searchQ := strings.TrimSpace(r.URL.Query().Get("q"))
	llmFilter := strings.TrimSpace(r.URL.Query().Get("llm"))
	planFilter := strings.TrimSpace(r.URL.Query().Get("plan"))
	activityFilter := strings.TrimSpace(r.URL.Query().Get("activity"))
	sortBy := strings.TrimSpace(r.URL.Query().Get("sort"))
	order := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("order")))
	if order != "asc" {
		order = "desc"
	}
	limit, offset := parseLimitOffset(r, 25, 100)

	orderCol := "last_active_at"
	switch sortBy {
	case "username":
		orderCol = "username"
	case "created_at":
		orderCol = "created_at"
	case "llm_requests":
		orderCol = "llm_total_requests"
	case "meals_count":
		orderCol = "meals_count"
	default:
		orderCol = "last_active_at"
	}

	query := fmt.Sprintf(`
		WITH user_stats AS (
			SELECT
				u.id,
				u.username,
				COALESCE(u.email, '') AS email,
				COALESCE(u.name, '') AS name,
				u.created_at,
				u.llm_enabled,
				u.llm_disabled_reason,
				u.llm_updated_at,
				u.llm_banned_until,
				u.llm_ban_reason,
				COALESCE(se.strikes_24h, 0) AS security_strikes_24h,
				(adm.id IS NOT NULL OR sub.id IS NOT NULL OR gft.id IS NOT NULL) AS is_pro,
				CASE
					WHEN adm.id IS NOT NULL THEN 'admin'
					WHEN sub.id IS NOT NULL THEN 'subscription'
					WHEN gft.id IS NOT NULL THEN 'gift'
					ELSE 'none'
				END AS plan_source,
				CASE
					WHEN adm.id IS NOT NULL AND adm.is_lifetime THEN 'lifetime'
					WHEN adm.id IS NOT NULL THEN 'active'
					WHEN sub.id IS NOT NULL THEN sub.status
					WHEN gft.id IS NOT NULL THEN 'active'
					ELSE 'free'
				END AS plan_status,
				CASE
					WHEN adm.id IS NOT NULL THEN 'admin'
					WHEN sub.id IS NOT NULL THEN sub.provider
					WHEN gft.id IS NOT NULL THEN 'gift'
					ELSE 'none'
				END AS plan_provider,
				CASE
					WHEN adm.id IS NOT NULL THEN adm.ends_at
					WHEN sub.id IS NOT NULL THEN sub.current_period_end
					WHEN gft.id IS NOT NULL THEN gft.ends_at
					ELSE NULL
				END AS plan_ends_at,
				COALESCE(adm.is_lifetime, FALSE) AS plan_is_lifetime,
				(stripe_sub.id IS NOT NULL) AS has_active_stripe,
				COALESCE(p.age, 25) AS age,
				COALESCE(p.height_cm, 175.0) AS height_cm,
				COALESCE(p.weight_kg, 75.0) AS weight_kg,
				COALESCE(p.sex, 'male') AS sex,
				COALESCE(p.activity_level, 'moderate') AS activity_level,
				COALESCE(p.goal_deficit_kcal, 400) AS goal_deficit_kcal,
				COALESCE(p.timezone, 'Europe/Kyiv') AS timezone,
				COALESCE(m.meals_count, 0) AS meals_count,
				m.last_meal_at,
				COALESCE(wk.workouts_count, 0) AS workouts_count,
				COALESCE(tr.llm_total_requests, 0) AS llm_total_requests,
				COALESCE(tr.llm_done_requests, 0) AS llm_done_requests,
				COALESCE(tr.llm_error_requests, 0) AS llm_error_requests,
				COALESCE(tr.llm_avg_duration_ms, 0) AS llm_avg_duration_ms,
				tr.last_llm_at,
				COALESCE(ss.active_sessions, 0) AS active_sessions,
				GREATEST(
					COALESCE(tr.last_llm_at, u.created_at),
					COALESCE(m.last_meal_at, u.created_at),
					COALESCE(wk.last_workout_at, u.created_at),
					u.created_at
				) AS last_active_at
			FROM users u
			LEFT JOIN user_profiles p ON p.user_id = u.id
			LEFT JOIN LATERAL (
				SELECT id, ends_at, is_lifetime
				FROM entitlements
				WHERE user_id = u.id AND source = 'admin' AND revoked_at IS NULL
				  AND (is_lifetime = TRUE OR (ends_at IS NOT NULL AND ends_at > NOW()))
				ORDER BY is_lifetime DESC, ends_at DESC NULLS FIRST
				LIMIT 1
			) adm ON TRUE
			LEFT JOIN LATERAL (
				SELECT id, provider, status, current_period_end
				FROM subscriptions
				WHERE user_id = u.id AND status IN ('trialing', 'active') AND current_period_end > NOW()
				ORDER BY current_period_end DESC
				LIMIT 1
			) sub ON TRUE
			LEFT JOIN LATERAL (
				SELECT id, ends_at
				FROM entitlements
				WHERE user_id = u.id AND source = 'gift' AND revoked_at IS NULL
				  AND ends_at IS NOT NULL AND ends_at > NOW()
				ORDER BY ends_at DESC
				LIMIT 1
			) gft ON TRUE
			LEFT JOIN LATERAL (
				SELECT id
				FROM subscriptions
				WHERE user_id = u.id AND provider = 'stripe' AND status IN ('trialing', 'active') AND current_period_end > NOW()
				LIMIT 1
			) stripe_sub ON TRUE
			LEFT JOIN (
				SELECT user_id, COUNT(*)::int AS meals_count, MAX(created_at) AS last_meal_at
				FROM meal_entries GROUP BY user_id
			) m ON m.user_id = u.id
			LEFT JOIN (
				SELECT user_id, COUNT(*)::int AS workouts_count, MAX(created_at) AS last_workout_at
				FROM workout_entries GROUP BY user_id
			) wk ON wk.user_id = u.id
			LEFT JOIN (
				SELECT
					user_id,
					COUNT(*)::int AS llm_total_requests,
					COUNT(*) FILTER (WHERE status = 'done')::int AS llm_done_requests,
					COUNT(*) FILTER (WHERE status = 'error')::int AS llm_error_requests,
					COALESCE(AVG(total_duration_ms) FILTER (WHERE total_duration_ms > 0), 0)::int AS llm_avg_duration_ms,
					MAX(started_at) AS last_llm_at
				FROM llm_traces
				WHERE user_id <> ''
				GROUP BY user_id
			) tr ON tr.user_id = u.id::text
			LEFT JOIN (
				SELECT user_id, COUNT(*)::int AS active_sessions
				FROM user_sessions
				WHERE revoked_at IS NULL AND expires_at > NOW()
				GROUP BY user_id
			) ss ON ss.user_id = u.id
			LEFT JOIN (
				SELECT user_id, COUNT(*)::int AS strikes_24h
				FROM user_security_events
				WHERE created_at >= NOW() - INTERVAL '24 hours'
				GROUP BY user_id
			) se ON se.user_id = u.id
		),
		filtered AS (
			SELECT * FROM user_stats
			WHERE ($1 = '' OR username ILIKE '%%' || $1 || '%%' OR email ILIKE '%%' || $1 || '%%' OR name ILIKE '%%' || $1 || '%%' OR id::text ILIKE '%%' || $1 || '%%')
			  AND (
				$2 = '' OR $2 = 'all'
				OR ($2 = 'enabled' AND llm_enabled = TRUE AND (llm_banned_until IS NULL OR llm_banned_until <= NOW()))
				OR ($2 = 'disabled' AND (llm_enabled = FALSE OR (llm_banned_until IS NOT NULL AND llm_banned_until > NOW())))
			  )
			  AND (
				$3 = '' OR $3 = 'all'
				OR ($3 = 'active_7d' AND last_active_at >= NOW() - INTERVAL '7 days')
				OR ($3 = 'active_30d' AND last_active_at >= NOW() - INTERVAL '30 days')
				OR ($3 = 'inactive' AND last_active_at < NOW() - INTERVAL '7 days')
			  )
			  AND (
				$6 = '' OR $6 = 'all'
				OR ($6 = 'free' AND is_pro = FALSE)
				OR ($6 = 'trial' AND plan_source = 'subscription' AND plan_status = 'trialing')
				OR ($6 = 'active_pro' AND is_pro = TRUE)
				OR ($6 = 'admin_grant' AND plan_source = 'admin')
				OR ($6 = 'gift' AND plan_source = 'gift')
			  )
		)
		SELECT
			id::text, username, email, name, created_at, llm_enabled, llm_disabled_reason, llm_updated_at,
			llm_banned_until, llm_ban_reason, security_strikes_24h,
			is_pro, plan_source, plan_status, plan_provider, plan_ends_at, plan_is_lifetime, has_active_stripe,
			age, height_cm, weight_kg, sex, activity_level, goal_deficit_kcal, timezone,
			meals_count, workouts_count, llm_total_requests, llm_done_requests, llm_error_requests,
			llm_avg_duration_ms, active_sessions, last_llm_at, last_meal_at, last_active_at,
			COUNT(*) OVER()::int AS total_count
		FROM filtered
		ORDER BY %s %s NULLS LAST
		LIMIT $4 OFFSET $5
	`, orderCol, strings.ToUpper(order))

	rows, err := s.db.Query(ctx, query, searchQ, llmFilter, activityFilter, limit, offset, planFilter)
	if err != nil {
		log.Printf("admin list users error: %v", err)
		writeError(w, http.StatusInternalServerError, "failed to load users")
		return
	}
	defer rows.Close()

	users := make([]AdminUserItem, 0)
	total := 0
	for rows.Next() {
		var u AdminUserItem
		if err := rows.Scan(
			&u.ID, &u.Username, &u.Email, &u.Name, &u.CreatedAt, &u.LLMEnabled, &u.LLMDisabledReason, &u.LLMUpdatedAt,
			&u.LLMBannedUntil, &u.LLMBanReason, &u.SecurityStrikes24h,
			&u.IsPro, &u.PlanSource, &u.PlanStatus, &u.PlanProvider, &u.PlanEndsAt, &u.PlanIsLifetime, &u.HasActiveStripe,
			&u.Age, &u.HeightCm, &u.WeightKg, &u.Sex, &u.ActivityLevel, &u.GoalDeficitKcal, &u.Timezone,
			&u.MealsCount, &u.WorkoutsCount, &u.LLMTotalRequests, &u.LLMDoneRequests, &u.LLMErrorRequests,
			&u.LLMAvgDurationMs, &u.ActiveSessions, &u.LastLLMAt, &u.LastMealAt, &u.LastActiveAt,
			&total,
		); err != nil {
			log.Printf("scan user error: %v", err)
			continue
		}
		users = append(users, u)
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"users":    users,
		"total":    total,
		"limit":    limit,
		"offset":   offset,
		"has_more": offset+len(users) < total,
	})
}

func (s *Server) handleAdminUpdateUserLLMAccess(w http.ResponseWriter, r *http.Request) {
	userID := strings.TrimSpace(r.PathValue("id"))
	if userID == "" {
		writeError(w, http.StatusBadRequest, "missing user id")
		return
	}

	var req struct {
		LLMEnabled bool   `json:"llm_enabled"`
		Reason     string `json:"reason"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}

	reason := strings.TrimSpace(req.Reason)
	if req.LLMEnabled {
		reason = ""
	}

	var username string
	var updatedAt time.Time
	err := s.db.QueryRow(r.Context(), `
		UPDATE users
		SET llm_enabled = $2,
		    llm_disabled_reason = $3,
		    llm_banned_until = CASE WHEN $2 THEN NULL ELSE llm_banned_until END,
		    llm_ban_reason = CASE WHEN $2 THEN '' ELSE llm_ban_reason END,
		    llm_updated_at = NOW()
		WHERE id = $1::uuid
		RETURNING username, llm_updated_at
	`, userID, req.LLMEnabled, reason).Scan(&username, &updatedAt)
	if err != nil {
		if err == pgx.ErrNoRows {
			writeError(w, http.StatusNotFound, "user not found")
			return
		}
		writeError(w, http.StatusBadRequest, "failed to update user: "+err.Error())
		return
	}

	log.Printf("admin updated LLM access for user %s: enabled=%t reason=%q", username, req.LLMEnabled, reason)

	writeJSON(w, http.StatusOK, map[string]any{
		"user_id":             userID,
		"username":            username,
		"llm_enabled":         req.LLMEnabled,
		"llm_disabled_reason": reason,
		"llm_updated_at":      updatedAt,
	})
}
