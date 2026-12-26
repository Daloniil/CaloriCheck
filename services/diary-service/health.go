package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

type HealthMetrics struct {
	Steps      int        `json:"steps"`
	ActiveKcal float64    `json:"active_kcal"`
	Source     string     `json:"source,omitempty"`
	UpdatedAt  *time.Time `json:"updated_at,omitempty"`
}

func (s *Server) ensureHealthSchema(ctx context.Context) error {
	_, err := s.db.Exec(ctx, `
		CREATE TABLE IF NOT EXISTS user_api_keys (
			user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
			api_key TEXT NOT NULL UNIQUE,
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		);
		CREATE TABLE IF NOT EXISTS daily_health_metrics (
			user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			entry_date DATE NOT NULL,
			steps INT NOT NULL DEFAULT 0,
			active_kcal NUMERIC(8,2) NOT NULL DEFAULT 0,
			source TEXT NOT NULL DEFAULT 'apple_health',
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			PRIMARY KEY (user_id, entry_date)
		);
		CREATE INDEX IF NOT EXISTS idx_daily_health_metrics_user_date
			ON daily_health_metrics (user_id, entry_date DESC);
	`)
	return err
}

func generateHealthAPIKey() (string, error) {
	b := make([]byte, 24)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return "cc_" + hex.EncodeToString(b), nil
}

func (s *Server) getOrCreateAPIKey(ctx context.Context, userID string) (string, error) {
	var key string
	err := s.db.QueryRow(ctx, `SELECT api_key FROM user_api_keys WHERE user_id = $1::uuid`, userID).Scan(&key)
	if err == nil && key != "" {
		return key, nil
	}
	if err != nil && err != pgx.ErrNoRows {
		return "", err
	}
	newKey, err := generateHealthAPIKey()
	if err != nil {
		return "", err
	}
	err = s.db.QueryRow(ctx, `
		INSERT INTO user_api_keys (user_id, api_key)
		VALUES ($1::uuid, $2)
		ON CONFLICT (user_id) DO UPDATE SET user_id = EXCLUDED.user_id
		RETURNING api_key
	`, userID, newKey).Scan(&key)
	return key, err
}

func (s *Server) handleGetHealthKey(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("X-User-ID")
	if userID == "" {
		writeError(w, http.StatusUnauthorized, "missing user context")
		return
	}
	key, err := s.getOrCreateAPIKey(r.Context(), userID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load api key")
		return
	}

	var lastSynced *time.Time
	var lastSteps int
	var lastActive float64
	err = s.db.QueryRow(r.Context(), `
		SELECT updated_at, steps, active_kcal
		FROM daily_health_metrics
		WHERE user_id = $1::uuid
		ORDER BY updated_at DESC
		LIMIT 1
	`, userID).Scan(&lastSynced, &lastSteps, &lastActive)
	if err != nil && err != pgx.ErrNoRows {
		log.Printf("health-key last sync query error: %v", err)
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"api_key":          key,
		"webhook_url":      "https://calorivoice.uk/api/health/sync",
		"last_synced_at":   lastSynced,
		"last_steps":       lastSteps,
		"last_active_kcal": lastActive,
	})
}

func (s *Server) handleRotateHealthKey(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("X-User-ID")
	if userID == "" {
		writeError(w, http.StatusUnauthorized, "missing user context")
		return
	}
	newKey, err := generateHealthAPIKey()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to generate key")
		return
	}
	_, err = s.db.Exec(r.Context(), `
		INSERT INTO user_api_keys (user_id, api_key, created_at)
		VALUES ($1::uuid, $2, NOW())
		ON CONFLICT (user_id) DO UPDATE SET api_key = EXCLUDED.api_key, created_at = NOW()
	`, userID, newKey)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to rotate api key")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"api_key":     newKey,
		"webhook_url": "https://calorivoice.uk/api/health/sync",
	})
}

var numRe = regexp.MustCompile(`-?\d+(?:[.,]\d+)?`)

// parseFlexibleNumber handles numbers, strings with locale formatting/units ("8 420", "412,5 ккал"),
// newline-delimited lists of samples from iOS Shortcuts, or JSON arrays of numbers/strings.
func parseFlexibleNumber(v any) (float64, bool) {
	if v == nil {
		return 0, false
	}
	switch val := v.(type) {
	case float64:
		if math.IsNaN(val) || math.IsInf(val, 0) {
			return 0, false
		}
		return val, true
	case json.Number:
		if f, err := val.Float64(); err == nil {
			return f, true
		}
		return 0, false
	case []any:
		var sum float64
		var found bool
		for _, item := range val {
			if f, ok := parseFlexibleNumber(item); ok {
				sum += f
				found = true
			}
		}
		return sum, found
	case string:
		trimmed := strings.TrimSpace(val)
		if trimmed == "" {
			return 0, false
		}
		// Split by newlines in case iOS Shortcuts joined multiple Health samples with \n
		lines := strings.Split(trimmed, "\n")
		var sum float64
		var found bool
		for _, line := range lines {
			// Strip regular spaces, NBSP, narrow NBSP used as thousands separators
			cleaned := strings.NewReplacer(" ", "", "\u00a0", "", "\u202f", "").Replace(line)
			match := numRe.FindString(cleaned)
			if match == "" {
				continue
			}
			normalized := strings.ReplaceAll(match, ",", ".")
			if f, err := strconv.ParseFloat(normalized, 64); err == nil {
				sum += f
				found = true
			}
		}
		return sum, found
	default:
		s := fmt.Sprint(val)
		return parseFlexibleNumber(s)
	}
}

func extractAPIKey(r *http.Request, body map[string]any) string {
	if k := strings.TrimSpace(r.Header.Get("X-API-Key")); k != "" {
		return k
	}
	if auth := strings.TrimSpace(r.Header.Get("Authorization")); strings.HasPrefix(auth, "Bearer ") {
		return strings.TrimSpace(strings.TrimPrefix(auth, "Bearer "))
	}
	if k := strings.TrimSpace(r.URL.Query().Get("token")); k != "" {
		return k
	}
	if k := strings.TrimSpace(r.URL.Query().Get("key")); k != "" {
		return k
	}
	if body != nil {
		if raw, ok := body["token"].(string); ok && strings.TrimSpace(raw) != "" {
			return strings.TrimSpace(raw)
		}
		if raw, ok := body["api_key"].(string); ok && strings.TrimSpace(raw) != "" {
			return strings.TrimSpace(raw)
		}
	}
	return ""
}

func (s *Server) handleHealthSync(w http.ResponseWriter, r *http.Request) {
	var body map[string]any
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}

	apiKey := extractAPIKey(r, body)
	if apiKey == "" {
		writeError(w, http.StatusUnauthorized, "missing X-API-Key or token")
		return
	}

	ctx := r.Context()
	var userID string
	var tzName string
	err := s.db.QueryRow(ctx, `
		SELECT k.user_id::text, COALESCE(p.timezone, 'Europe/Kyiv')
		FROM user_api_keys k
		LEFT JOIN user_profiles p ON p.user_id = k.user_id
		WHERE k.api_key = $1
	`, apiKey).Scan(&userID, &tzName)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "invalid api key")
		return
	}

	// Determine target date in user's local timezone if not provided
	dateStr := ""
	if rawDate, ok := body["date"].(string); ok && len(strings.TrimSpace(rawDate)) >= 10 {
		candidate := strings.TrimSpace(rawDate)[:10]
		if _, err := time.Parse("2006-01-02", candidate); err == nil {
			dateStr = candidate
		}
	}
	if dateStr == "" {
		loc, err := time.LoadLocation(tzName)
		if err != nil {
			loc = time.UTC
		}
		dateStr = time.Now().In(loc).Format("2006-01-02")
	}

	stepsVal, hasSteps := parseFlexibleNumber(body["steps"])
	activeVal, hasActive := parseFlexibleNumber(body["active_kcal"])
	if !hasActive {
		activeVal, hasActive = parseFlexibleNumber(body["active_energy"])
	}
	if !hasActive {
		activeVal, hasActive = parseFlexibleNumber(body["calories"])
	}

	if !hasSteps && !hasActive {
		writeError(w, http.StatusBadRequest, "provide at least one of steps or active_kcal")
		return
	}

	stepsInt := int(math.Max(0, math.Round(stepsVal)))
	activeKcal := round1(math.Max(0, activeVal))
	source := "apple_health"
	if sRaw, ok := body["source"].(string); ok && strings.TrimSpace(sRaw) != "" {
		source = strings.TrimSpace(sRaw)
	}

	// Upsert without clobbering a field that wasn't sent in this request
	var finalSteps int
	var finalActive float64
	var updatedAt time.Time
	err = s.db.QueryRow(ctx, `
		INSERT INTO daily_health_metrics (user_id, entry_date, steps, active_kcal, source, updated_at)
		VALUES ($1::uuid, $2::date, $3, $4, $5, NOW())
		ON CONFLICT (user_id, entry_date) DO UPDATE SET
			steps = CASE WHEN $6 THEN EXCLUDED.steps ELSE daily_health_metrics.steps END,
			active_kcal = CASE WHEN $7 THEN EXCLUDED.active_kcal ELSE daily_health_metrics.active_kcal END,
			source = EXCLUDED.source,
			updated_at = NOW()
		RETURNING steps, active_kcal, updated_at
	`, userID, dateStr, stepsInt, activeKcal, source, hasSteps, hasActive).Scan(&finalSteps, &finalActive, &updatedAt)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save health metrics: "+err.Error())
		return
	}

	log.Printf("health sync: user=%s date=%s steps=%d active_kcal=%.1f", userID, dateStr, finalSteps, finalActive)
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":          true,
		"date":        dateStr,
		"steps":       finalSteps,
		"active_kcal": finalActive,
		"updated_at":  updatedAt,
	})
}
