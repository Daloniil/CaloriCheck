package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

type DailyProReport struct {
	ID         string          `json:"id"`
	UserID     string          `json:"user_id"`
	ReportDate string          `json:"report_date"`
	PeriodDays int             `json:"period_days"`
	Content    string          `json:"content"`
	Metrics    json.RawMessage `json:"metrics"`
	CreatedAt  time.Time       `json:"created_at"`
}

func (s *Server) ensureDailyReportSchema(ctx context.Context) error {
	_, err := s.db.Exec(ctx, `
		CREATE TABLE IF NOT EXISTS daily_pro_reports (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			report_date DATE NOT NULL,
			period_days INT NOT NULL DEFAULT 14 CHECK (period_days IN (7, 14, 30)),
			content TEXT NOT NULL,
			metrics JSONB NOT NULL DEFAULT '{}'::jsonb,
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			UNIQUE (user_id, report_date)
		);

		ALTER TABLE daily_pro_reports
			ADD COLUMN IF NOT EXISTS period_days INT NOT NULL DEFAULT 14;

		CREATE INDEX IF NOT EXISTS idx_daily_pro_reports_user_date
			ON daily_pro_reports (user_id, report_date DESC);

		INSERT INTO schema_migrations (version) VALUES ('011_daily_pro_reports'), ('012_daily_report_period')
		ON CONFLICT (version) DO NOTHING;
	`)
	return err
}

func (s *Server) fetchDailyReport(ctx context.Context, userID, reportDate string) (*DailyProReport, error) {
	var rep DailyProReport
	err := s.db.QueryRow(ctx, `
		SELECT id::text, user_id::text, TO_CHAR(report_date, 'YYYY-MM-DD'), period_days, content, metrics, created_at
		FROM daily_pro_reports
		WHERE user_id = $1::uuid AND report_date = $2::date
	`, userID, reportDate).Scan(
		&rep.ID, &rep.UserID, &rep.ReportDate, &rep.PeriodDays, &rep.Content, &rep.Metrics, &rep.CreatedAt,
	)
	if err != nil {
		if err == pgx.ErrNoRows {
			return nil, nil
		}
		return nil, err
	}
	return &rep, nil
}

func (s *Server) fetchDailyReportHistory(ctx context.Context, userID string, limit int) ([]DailyProReport, error) {
	if limit <= 0 || limit > 60 {
		limit = 30
	}
	rows, err := s.db.Query(ctx, `
		SELECT id::text, user_id::text, TO_CHAR(report_date, 'YYYY-MM-DD'), period_days, content, metrics, created_at
		FROM daily_pro_reports
		WHERE user_id = $1::uuid
		ORDER BY report_date DESC
		LIMIT $2
	`, userID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	list := make([]DailyProReport, 0)
	for rows.Next() {
		var rep DailyProReport
		if err := rows.Scan(
			&rep.ID, &rep.UserID, &rep.ReportDate, &rep.PeriodDays, &rep.Content, &rep.Metrics, &rep.CreatedAt,
		); err == nil {
			list = append(list, rep)
		}
	}
	return list, nil
}

// GET /api/coach/daily-report?date=YYYY-MM-DD — today's status + report
func (s *Server) handleGetDailyProReport(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("X-User-ID")
	if userID == "" {
		writeError(w, http.StatusUnauthorized, "missing user context")
		return
	}
	reportDate := strings.TrimSpace(r.URL.Query().Get("date"))
	if reportDate == "" {
		reportDate = time.Now().UTC().Format("2006-01-02")
	}

	ent, _ := s.computeEntitlement(r.Context(), userID)
	rep, err := s.fetchDailyReport(r.Context(), userID, reportDate)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load daily report")
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"is_pro":       ent.IsPro,
		"report_date":  reportDate,
		"used_today":   rep != nil,
		"can_generate": ent.IsPro && rep == nil,
		"report":       rep,
	})
}

// GET /api/coach/daily-reports — full journal of user's past reports (readable even in Free read-only mode)
func (s *Server) handleListDailyProReports(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("X-User-ID")
	if userID == "" {
		writeError(w, http.StatusUnauthorized, "missing user context")
		return
	}
	limit := 30
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 && n <= 60 {
			limit = n
		}
	}
	list, err := s.fetchDailyReportHistory(r.Context(), userID, limit)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load report journal")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"reports": list})
}

// Internal: GET /internal/coach/daily-report?user_id=...&date=YYYY-MM-DD
func (s *Server) handleInternalGetDailyProReport(w http.ResponseWriter, r *http.Request) {
	userID := strings.TrimSpace(r.URL.Query().Get("user_id"))
	reportDate := strings.TrimSpace(r.URL.Query().Get("date"))
	if userID == "" || reportDate == "" {
		writeError(w, http.StatusBadRequest, "missing user_id or date")
		return
	}
	rep, err := s.fetchDailyReport(r.Context(), userID, reportDate)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load daily report")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"exists": rep != nil,
		"report": rep,
	})
}

// Internal: GET /internal/coach/daily-reports?user_id=...&limit=5 (for AI Coach & report-over-report comparison)
func (s *Server) handleInternalListDailyProReports(w http.ResponseWriter, r *http.Request) {
	userID := strings.TrimSpace(r.URL.Query().Get("user_id"))
	if userID == "" {
		writeError(w, http.StatusBadRequest, "missing user_id")
		return
	}
	limit := 5
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 && n <= 30 {
			limit = n
		}
	}
	list, err := s.fetchDailyReportHistory(r.Context(), userID, limit)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load reports")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"reports": list})
}

// Internal: POST /internal/coach/daily-report (enforces UNIQUE(user_id, report_date))
func (s *Server) handleInternalSaveDailyProReport(w http.ResponseWriter, r *http.Request) {
	var req struct {
		UserID     string          `json:"user_id"`
		ReportDate string          `json:"report_date"`
		PeriodDays int             `json:"period_days"`
		Content    string          `json:"content"`
		Metrics    json.RawMessage `json:"metrics"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if req.UserID == "" || req.ReportDate == "" || strings.TrimSpace(req.Content) == "" {
		writeError(w, http.StatusBadRequest, "missing required fields")
		return
	}
	if req.PeriodDays != 7 && req.PeriodDays != 14 && req.PeriodDays != 30 {
		req.PeriodDays = 14
	}
	if len(req.Metrics) == 0 {
		req.Metrics = json.RawMessage("{}")
	}

	var rep DailyProReport
	err := s.db.QueryRow(r.Context(), `
		INSERT INTO daily_pro_reports (user_id, report_date, period_days, content, metrics)
		VALUES ($1::uuid, $2::date, $3, $4, $5::jsonb)
		RETURNING id::text, user_id::text, TO_CHAR(report_date, 'YYYY-MM-DD'), period_days, content, metrics, created_at
	`, req.UserID, req.ReportDate, req.PeriodDays, req.Content, req.Metrics).Scan(
		&rep.ID, &rep.UserID, &rep.ReportDate, &rep.PeriodDays, &rep.Content, &rep.Metrics, &rep.CreatedAt,
	)
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			existing, _ := s.fetchDailyReport(r.Context(), req.UserID, req.ReportDate)
			writeJSON(w, http.StatusConflict, map[string]any{
				"error":  "Полный разбор уже сформирован сегодня. Новый разбор будет доступен завтра.",
				"report": existing,
			})
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to save daily report")
		return
	}
	writeJSON(w, http.StatusCreated, rep)
}
