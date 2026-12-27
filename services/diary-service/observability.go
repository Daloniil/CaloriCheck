package main

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"log"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

type ServiceLogEntry struct {
	ID         int64           `json:"id"`
	CreatedAt  time.Time       `json:"created_at"`
	Service    string          `json:"service"`
	Level      string          `json:"level"`
	Message    string          `json:"message"`
	Method     string          `json:"method,omitempty"`
	Path       string          `json:"path,omitempty"`
	StatusCode int             `json:"status_code,omitempty"`
	DurationMs int             `json:"duration_ms,omitempty"`
	UserID     string          `json:"user_id,omitempty"`
	TraceID    string          `json:"trace_id,omitempty"`
	Metadata   json.RawMessage `json:"metadata,omitempty"`
}

type LLMTrace struct {
	ID              string          `json:"id"`
	JobID           string          `json:"job_id"`
	UserID          string          `json:"user_id"`
	Username        string          `json:"username"`
	Status          string          `json:"status"`
	Transcript      string          `json:"transcript"`
	Model           string          `json:"model"`
	StartedAt       time.Time       `json:"started_at"`
	FinishedAt      *time.Time      `json:"finished_at,omitempty"`
	TotalDurationMs int             `json:"total_duration_ms"`
	StepCount       int             `json:"step_count"`
	ErrorText       string          `json:"error_text,omitempty"`
	ResultSummary   json.RawMessage `json:"result_summary,omitempty"`
	Steps           []LLMTraceStep  `json:"steps,omitempty"`
}

type LLMTraceStep struct {
	ID            int64           `json:"id"`
	TraceID       string          `json:"trace_id"`
	StepOrder     int             `json:"step_order"`
	StepType      string          `json:"step_type"`
	Name          string          `json:"name"`
	Status        string          `json:"status"`
	StartedAt     time.Time       `json:"started_at"`
	DurationMs    int             `json:"duration_ms"`
	InputPayload  json.RawMessage `json:"input_payload"`
	OutputPayload json.RawMessage `json:"output_payload"`
	ErrorText     string          `json:"error_text,omitempty"`
}

func (s *Server) ensureObservabilitySchema(ctx context.Context) error {
	_, err := s.db.Exec(ctx, `
		CREATE TABLE IF NOT EXISTS service_logs (
			id BIGSERIAL PRIMARY KEY,
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			service TEXT NOT NULL,
			level TEXT NOT NULL DEFAULT 'info',
			message TEXT NOT NULL,
			method TEXT NOT NULL DEFAULT '',
			path TEXT NOT NULL DEFAULT '',
			status_code INT NOT NULL DEFAULT 0,
			duration_ms INT NOT NULL DEFAULT 0,
			user_id TEXT NOT NULL DEFAULT '',
			trace_id TEXT NOT NULL DEFAULT '',
			metadata JSONB NOT NULL DEFAULT '{}'::jsonb
		);
		CREATE INDEX IF NOT EXISTS idx_service_logs_created_at ON service_logs (created_at DESC);
		CREATE INDEX IF NOT EXISTS idx_service_logs_service_level ON service_logs (service, level, created_at DESC);

		CREATE TABLE IF NOT EXISTS llm_traces (
			id UUID PRIMARY KEY,
			job_id TEXT UNIQUE NOT NULL,
			user_id TEXT NOT NULL DEFAULT '',
			username TEXT NOT NULL DEFAULT '',
			status TEXT NOT NULL DEFAULT 'processing',
			transcript TEXT NOT NULL DEFAULT '',
			model TEXT NOT NULL DEFAULT '',
			started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			finished_at TIMESTAMPTZ,
			total_duration_ms INT NOT NULL DEFAULT 0,
			step_count INT NOT NULL DEFAULT 0,
			error_text TEXT NOT NULL DEFAULT '',
			result_summary JSONB NOT NULL DEFAULT '{}'::jsonb
		);
		CREATE INDEX IF NOT EXISTS idx_llm_traces_started_at ON llm_traces (started_at DESC);
		CREATE INDEX IF NOT EXISTS idx_llm_traces_status ON llm_traces (status, started_at DESC);

		CREATE TABLE IF NOT EXISTS llm_trace_steps (
			id BIGSERIAL PRIMARY KEY,
			trace_id UUID NOT NULL REFERENCES llm_traces(id) ON DELETE CASCADE,
			step_order INT NOT NULL,
			step_type TEXT NOT NULL,
			name TEXT NOT NULL,
			status TEXT NOT NULL DEFAULT 'ok',
			started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			duration_ms INT NOT NULL DEFAULT 0,
			input_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
			output_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
			error_text TEXT NOT NULL DEFAULT ''
		);
		CREATE INDEX IF NOT EXISTS idx_llm_trace_steps_trace_order ON llm_trace_steps (trace_id, step_order ASC);
	`)
	return err
}

// recordInternalLog persists a diary-service log asynchronously without blocking handlers.
func (s *Server) recordInternalLog(level, message, method, path string, statusCode, durationMs int, userID string, meta map[string]any) {
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		metaBytes := []byte(`{}`)
		if len(meta) > 0 {
			if b, err := json.Marshal(meta); err == nil {
				metaBytes = b
			}
		}
		_, _ = s.db.Exec(ctx, `
			INSERT INTO service_logs (service, level, message, method, path, status_code, duration_ms, user_id, metadata)
			VALUES ('diary-service', $1, $2, $3, $4, $5, $6, $7, $8::jsonb)
		`, level, message, method, path, statusCode, durationMs, userID, metaBytes)
	}()
}

// ---- Internal Ingest Endpoints (called by api-gateway, auth-service, ai-orchestrator) ----

func (s *Server) handleInternalIngestLog(w http.ResponseWriter, r *http.Request) {
	var req ServiceLogEntry
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if req.Service == "" {
		req.Service = "unknown"
	}
	if req.Level == "" {
		req.Level = "info"
	}
	if len(req.Metadata) == 0 {
		req.Metadata = json.RawMessage(`{}`)
	}

	_, err := s.db.Exec(r.Context(), `
		INSERT INTO service_logs (service, level, message, method, path, status_code, duration_ms, user_id, trace_id, metadata)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
	`, req.Service, strings.ToLower(req.Level), req.Message, req.Method, req.Path,
		req.StatusCode, req.DurationMs, req.UserID, req.TraceID, req.Metadata)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to store log")
		return
	}
	writeJSON(w, http.StatusCreated, map[string]bool{"ok": true})
}

func (s *Server) handleInternalCreateTrace(w http.ResponseWriter, r *http.Request) {
	var req LLMTrace
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if req.ID == "" || req.JobID == "" {
		writeError(w, http.StatusBadRequest, "id and job_id required")
		return
	}
	if req.Status == "" {
		req.Status = "processing"
	}
	if len(req.ResultSummary) == 0 {
		req.ResultSummary = json.RawMessage(`{}`)
	}

	_, err := s.db.Exec(r.Context(), `
		INSERT INTO llm_traces (id, job_id, user_id, username, status, transcript, model, result_summary)
		VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8::jsonb)
		ON CONFLICT (id) DO NOTHING
	`, req.ID, req.JobID, req.UserID, req.Username, req.Status, req.Transcript, req.Model, req.ResultSummary)
	if err != nil {
		writeError(w, http.StatusBadRequest, "failed to create trace: "+err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]string{"id": req.ID})
}

func (s *Server) handleInternalAddTraceStep(w http.ResponseWriter, r *http.Request) {
	traceID := r.PathValue("id")
	if traceID == "" {
		writeError(w, http.StatusBadRequest, "missing trace id")
		return
	}
	var req LLMTraceStep
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if req.Status == "" {
		req.Status = "ok"
	}
	if len(req.InputPayload) == 0 {
		req.InputPayload = json.RawMessage(`{}`)
	}
	if len(req.OutputPayload) == 0 {
		req.OutputPayload = json.RawMessage(`{}`)
	}

	ctx := r.Context()
	_, err := s.db.Exec(ctx, `
		INSERT INTO llm_trace_steps (trace_id, step_order, step_type, name, status, duration_ms, input_payload, output_payload, error_text)
		VALUES ($1::uuid, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9)
	`, traceID, req.StepOrder, req.StepType, req.Name, req.Status, req.DurationMs, req.InputPayload, req.OutputPayload, req.ErrorText)
	if err != nil {
		writeError(w, http.StatusBadRequest, "failed to insert trace step: "+err.Error())
		return
	}

	_, _ = s.db.Exec(ctx, `
		UPDATE llm_traces SET step_count = (SELECT COUNT(*) FROM llm_trace_steps WHERE trace_id = $1::uuid)
		WHERE id = $1::uuid
	`, traceID)

	writeJSON(w, http.StatusCreated, map[string]bool{"ok": true})
}

func (s *Server) handleInternalFinishTrace(w http.ResponseWriter, r *http.Request) {
	traceID := r.PathValue("id")
	if traceID == "" {
		writeError(w, http.StatusBadRequest, "missing trace id")
		return
	}
	var req struct {
		Status          string          `json:"status"`
		Transcript      string          `json:"transcript"`
		TotalDurationMs int             `json:"total_duration_ms"`
		ErrorText       string          `json:"error_text"`
		ResultSummary   json.RawMessage `json:"result_summary"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if len(req.ResultSummary) == 0 {
		req.ResultSummary = json.RawMessage(`{}`)
	}

	_, err := s.db.Exec(r.Context(), `
		UPDATE llm_traces
		SET status = CASE WHEN $2 <> '' THEN $2 ELSE status END,
		    transcript = CASE WHEN $3 <> '' THEN $3 ELSE transcript END,
		    total_duration_ms = CASE WHEN $4 > 0 THEN $4 ELSE total_duration_ms END,
		    error_text = $5,
		    result_summary = $6::jsonb,
		    finished_at = CASE WHEN $2 IN ('done', 'clarify', 'error') THEN NOW() ELSE finished_at END
		WHERE id = $1::uuid
	`, traceID, req.Status, req.Transcript, req.TotalDurationMs, req.ErrorText, req.ResultSummary)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update trace: "+err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// ---- Admin Auth & Read Endpoints (ONLY accessible via local-only admin-frontend on 127.0.0.1:8089) ----

func (s *Server) handleAdminLogin(w http.ResponseWriter, r *http.Request) {
	adminUser := os.Getenv("ADMIN_USERNAME")
	if adminUser == "" {
		adminUser = "admin"
	}
	adminPass := os.Getenv("ADMIN_PASSWORD")
	jwtSecret := []byte(os.Getenv("JWT_SECRET"))
	if adminPass == "" || len(jwtSecret) == 0 {
		writeError(w, http.StatusServiceUnavailable, "admin account is not configured")
		return
	}
	var req struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}
	uOk := subtle.ConstantTimeCompare([]byte(strings.TrimSpace(req.Username)), []byte(adminUser)) == 1
	pOk := subtle.ConstantTimeCompare([]byte(req.Password), []byte(adminPass)) == 1
	if !uOk || !pOk {
		writeError(w, http.StatusUnauthorized, "Неверный логин или пароль администратора")
		return
	}
	now := time.Now()
	tok := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
		"sub":      "admin",
		"username": adminUser,
		"role":     "admin",
		"iat":      now.Unix(),
		"exp":      now.Add(7 * 24 * time.Hour).Unix(),
	})
	signed, err := tok.SignedString(jwtSecret)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to sign admin token")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"access_token": signed,
		"username":     adminUser,
		"role":         "admin",
	})
}

func (s *Server) requireAdminAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		jwtSecret := []byte(os.Getenv("JWT_SECRET"))
		authHeader := r.Header.Get("Authorization")
		if !strings.HasPrefix(authHeader, "Bearer ") {
			writeError(w, http.StatusUnauthorized, "missing admin token")
			return
		}
		tokenStr := strings.TrimPrefix(authHeader, "Bearer ")
		token, err := jwt.Parse(tokenStr, func(t *jwt.Token) (any, error) {
			if t.Method != jwt.SigningMethodHS256 {
				return nil, jwt.ErrSignatureInvalid
			}
			return jwtSecret, nil
		})
		if err != nil || !token.Valid {
			writeError(w, http.StatusUnauthorized, "invalid or expired admin token")
			return
		}
		claims, ok := token.Claims.(jwt.MapClaims)
		if !ok || claims["role"] != "admin" {
			writeError(w, http.StatusForbidden, "admin access required")
			return
		}
		next(w, r)
	}
}

type ServiceHealthItem struct {
	Name      string `json:"name"`
	Status    string `json:"status"`
	LatencyMs int64  `json:"latency_ms"`
	Detail    string `json:"detail,omitempty"`
}

func probeHTTPService(name, url string) ServiceHealthItem {
	start := time.Now()
	client := &http.Client{Timeout: 2 * time.Second}
	resp, err := client.Get(url)
	lat := time.Since(start).Milliseconds()
	if err != nil {
		return ServiceHealthItem{Name: name, Status: "down", LatencyMs: lat, Detail: err.Error()}
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		return ServiceHealthItem{Name: name, Status: "up", LatencyMs: lat}
	}
	return ServiceHealthItem{Name: name, Status: "degraded", LatencyMs: lat, Detail: resp.Status}
}

func (s *Server) handleAdminOverview(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()

	// Live health checks
	authURL := os.Getenv("AUTH_SERVICE_URL")
	if authURL == "" {
		authURL = "http://auth-service:8081"
	}
	aiURL := os.Getenv("AI_SERVICE_URL")
	if aiURL == "" {
		aiURL = "http://ai-orchestrator:8083"
	}

	pgStart := time.Now()
	pgStatus := "up"
	pgDetail := ""
	if err := s.db.Ping(ctx); err != nil {
		pgStatus = "down"
		pgDetail = err.Error()
	}
	pgLat := time.Since(pgStart).Milliseconds()

	services := []ServiceHealthItem{
		{Name: "postgres", Status: pgStatus, LatencyMs: pgLat, Detail: pgDetail},
		{Name: "diary-service", Status: "up", LatencyMs: 1},
		probeHTTPService("auth-service", authURL+"/health"),
		probeHTTPService("ai-orchestrator", aiURL+"/health"),
	}

	var totalTraces24h, doneTraces24h, errorTraces24h, processingTraces int
	var avgDurationMs float64
	_ = s.db.QueryRow(ctx, `
		SELECT
			COUNT(*) FILTER (WHERE started_at >= NOW() - INTERVAL '24 hours'),
			COUNT(*) FILTER (WHERE started_at >= NOW() - INTERVAL '24 hours' AND status = 'done'),
			COUNT(*) FILTER (WHERE started_at >= NOW() - INTERVAL '24 hours' AND status = 'error'),
			COUNT(*) FILTER (WHERE status = 'processing' AND started_at >= NOW() - INTERVAL '15 minutes'),
			COALESCE(AVG(total_duration_ms) FILTER (WHERE started_at >= NOW() - INTERVAL '24 hours' AND total_duration_ms > 0), 0)
		FROM llm_traces
	`).Scan(&totalTraces24h, &doneTraces24h, &errorTraces24h, &processingTraces, &avgDurationMs)

	var totalLogs24h, errorLogs24h int
	_ = s.db.QueryRow(ctx, `
		SELECT
			COUNT(*),
			COUNT(*) FILTER (WHERE level = 'error')
		FROM service_logs
		WHERE created_at >= NOW() - INTERVAL '24 hours'
	`).Scan(&totalLogs24h, &errorLogs24h)

	writeJSON(w, http.StatusOK, map[string]any{
		"services": services,
		"stats_24h": map[string]any{
			"total_traces":      totalTraces24h,
			"done_traces":       doneTraces24h,
			"error_traces":      errorTraces24h,
			"processing_traces": processingTraces,
			"avg_duration_ms":   int(avgDurationMs),
			"total_logs":        totalLogs24h,
			"error_logs":        errorLogs24h,
		},
	})
}

func (s *Server) handleAdminListTraces(w http.ResponseWriter, r *http.Request) {
	limit := 50
	if lq := r.URL.Query().Get("limit"); lq != "" {
		if n, err := strconv.Atoi(lq); err == nil && n > 0 && n <= 200 {
			limit = n
		}
	}
	statusFilter := strings.TrimSpace(r.URL.Query().Get("status"))
	searchQ := strings.TrimSpace(r.URL.Query().Get("q"))

	rows, err := s.db.Query(r.Context(), `
		SELECT id::text, job_id, user_id, username, status, transcript, model,
		       started_at, finished_at, total_duration_ms, step_count, error_text, result_summary
		FROM llm_traces
		WHERE ($1 = '' OR status = $1)
		  AND ($2 = '' OR transcript ILIKE '%' || $2 || '%' OR username ILIKE '%' || $2 || '%' OR job_id ILIKE '%' || $2 || '%')
		ORDER BY started_at DESC
		LIMIT $3
	`, statusFilter, searchQ, limit)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load traces")
		return
	}
	defer rows.Close()

	traces := make([]LLMTrace, 0)
	for rows.Next() {
		var t LLMTrace
		var summaryBytes []byte
		if err := rows.Scan(
			&t.ID, &t.JobID, &t.UserID, &t.Username, &t.Status, &t.Transcript, &t.Model,
			&t.StartedAt, &t.FinishedAt, &t.TotalDurationMs, &t.StepCount, &t.ErrorText, &summaryBytes,
		); err != nil {
			log.Printf("scan trace error: %v", err)
			continue
		}
		t.ResultSummary = json.RawMessage(summaryBytes)
		traces = append(traces, t)
	}
	writeJSON(w, http.StatusOK, map[string]any{"traces": traces})
}

func (s *Server) handleAdminGetTrace(w http.ResponseWriter, r *http.Request) {
	traceID := r.PathValue("id")
	if traceID == "" {
		writeError(w, http.StatusBadRequest, "missing trace id")
		return
	}

	var t LLMTrace
	var summaryBytes []byte
	err := s.db.QueryRow(r.Context(), `
		SELECT id::text, job_id, user_id, username, status, transcript, model,
		       started_at, finished_at, total_duration_ms, step_count, error_text, result_summary
		FROM llm_traces
		WHERE id = $1::uuid
	`, traceID).Scan(
		&t.ID, &t.JobID, &t.UserID, &t.Username, &t.Status, &t.Transcript, &t.Model,
		&t.StartedAt, &t.FinishedAt, &t.TotalDurationMs, &t.StepCount, &t.ErrorText, &summaryBytes,
	)
	if err != nil {
		writeError(w, http.StatusNotFound, "trace not found")
		return
	}
	t.ResultSummary = json.RawMessage(summaryBytes)

	rows, err := s.db.Query(r.Context(), `
		SELECT id, trace_id::text, step_order, step_type, name, status,
		       started_at, duration_ms, input_payload, output_payload, error_text
		FROM llm_trace_steps
		WHERE trace_id = $1::uuid
		ORDER BY step_order ASC, id ASC
	`, traceID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load trace steps")
		return
	}
	defer rows.Close()

	steps := make([]LLMTraceStep, 0)
	for rows.Next() {
		var st LLMTraceStep
		var inB, outB []byte
		if err := rows.Scan(
			&st.ID, &st.TraceID, &st.StepOrder, &st.StepType, &st.Name, &st.Status,
			&st.StartedAt, &st.DurationMs, &inB, &outB, &st.ErrorText,
		); err != nil {
			continue
		}
		st.InputPayload = json.RawMessage(inB)
		st.OutputPayload = json.RawMessage(outB)
		steps = append(steps, st)
	}
	t.Steps = steps
	writeJSON(w, http.StatusOK, t)
}

func (s *Server) handleAdminListLogs(w http.ResponseWriter, r *http.Request) {
	limit := 100
	if lq := r.URL.Query().Get("limit"); lq != "" {
		if n, err := strconv.Atoi(lq); err == nil && n > 0 && n <= 500 {
			limit = n
		}
	}
	serviceFilter := strings.TrimSpace(r.URL.Query().Get("service"))
	levelFilter := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("level")))
	searchQ := strings.TrimSpace(r.URL.Query().Get("q"))

	rows, err := s.db.Query(r.Context(), `
		SELECT id, created_at, service, level, message, method, path, status_code, duration_ms, user_id, trace_id, metadata
		FROM service_logs
		WHERE ($1 = '' OR service = $1)
		  AND ($2 = '' OR level = $2)
		  AND ($3 = '' OR message ILIKE '%' || $3 || '%' OR path ILIKE '%' || $3 || '%' OR trace_id ILIKE '%' || $3 || '%')
		ORDER BY id DESC
		LIMIT $4
	`, serviceFilter, levelFilter, searchQ, limit)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load logs")
		return
	}
	defer rows.Close()

	logs := make([]ServiceLogEntry, 0)
	for rows.Next() {
		var entry ServiceLogEntry
		var metaB []byte
		if err := rows.Scan(
			&entry.ID, &entry.CreatedAt, &entry.Service, &entry.Level, &entry.Message,
			&entry.Method, &entry.Path, &entry.StatusCode, &entry.DurationMs,
			&entry.UserID, &entry.TraceID, &metaB,
		); err != nil {
			continue
		}
		entry.Metadata = json.RawMessage(metaB)
		logs = append(logs, entry)
	}
	writeJSON(w, http.StatusOK, map[string]any{"logs": logs})
}

func (s *Server) startObservabilityRetentionLoop() {
	go func() {
		ticker := time.NewTicker(6 * time.Hour)
		defer ticker.Stop()
		for range ticker.C {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			_, _ = s.db.Exec(ctx, `DELETE FROM service_logs WHERE created_at < NOW() - INTERVAL '14 days'`)
			_, _ = s.db.Exec(ctx, `DELETE FROM llm_traces WHERE started_at < NOW() - INTERVAL '30 days'`)
			cancel()
		}
	}()
}
