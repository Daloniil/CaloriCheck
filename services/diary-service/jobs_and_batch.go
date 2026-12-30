package main

import (
	"context"
	"encoding/json"
	"net/http"

	"github.com/jackc/pgx/v5"
)

type AIJobRecord struct {
	JobID       string          `json:"job_id"`
	UserID      string          `json:"user_id,omitempty"`
	JobType     string          `json:"job_type,omitempty"`
	Status      string          `json:"status"`
	Progress    int             `json:"progress"`
	NextCap     int             `json:"next_cap"`
	StageLabel  string          `json:"stage_label"`
	StepCurrent int             `json:"step_current"`
	StepTotal   int             `json:"step_total"`
	EntryDate   string          `json:"entry_date,omitempty"`
	Summary     string          `json:"summary,omitempty"`
	Detail      string          `json:"detail,omitempty"`
	Transcript  string          `json:"transcript,omitempty"`
	Result      json.RawMessage `json:"result,omitempty"`
	CreatedAtMs int64           `json:"created_at_ms,omitempty"`
}

func (s *Server) ensureArchitectureSchema(ctx context.Context) error {
	_, err := s.db.Exec(ctx, `
		CREATE TABLE IF NOT EXISTS schema_migrations (
			version TEXT PRIMARY KEY,
			applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		);
		CREATE TABLE IF NOT EXISTS ai_jobs (
			job_id TEXT PRIMARY KEY,
			user_id TEXT NOT NULL DEFAULT '',
			job_type TEXT NOT NULL DEFAULT 'voice',
			status TEXT NOT NULL DEFAULT 'processing',
			progress INT NOT NULL DEFAULT 0,
			next_cap INT NOT NULL DEFAULT 15,
			stage_label TEXT NOT NULL DEFAULT '',
			step_current INT NOT NULL DEFAULT 1,
			step_total INT NOT NULL DEFAULT 4,
			entry_date TEXT NOT NULL DEFAULT '',
			summary TEXT NOT NULL DEFAULT '',
			detail TEXT NOT NULL DEFAULT '',
			transcript TEXT NOT NULL DEFAULT '',
			result JSONB NOT NULL DEFAULT '{}'::jsonb,
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		);
		ALTER TABLE ai_jobs ADD COLUMN IF NOT EXISTS job_type TEXT NOT NULL DEFAULT 'voice';
		CREATE INDEX IF NOT EXISTS idx_ai_jobs_updated_at ON ai_jobs (updated_at DESC);
		CREATE INDEX IF NOT EXISTS idx_ai_jobs_user_status ON ai_jobs (user_id, status, updated_at DESC);
		INSERT INTO schema_migrations (version) VALUES
			('001_init'),
			('002_push'),
			('003_health_sync'),
			('004_observability'),
			('005_architecture_upgrade')
		ON CONFLICT (version) DO NOTHING;
	`)
	return err
}

func (s *Server) handleInternalUpsertJob(w http.ResponseWriter, r *http.Request) {
	var req AIJobRecord
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if req.JobID == "" {
		writeError(w, http.StatusBadRequest, "job_id required")
		return
	}
	if req.JobType == "" {
		req.JobType = "voice"
	}
	if req.Status == "" {
		req.Status = "processing"
	}
	if len(req.Result) == 0 {
		req.Result = json.RawMessage(`{}`)
	}

	_, err := s.db.Exec(r.Context(), `
		INSERT INTO ai_jobs (
			job_id, user_id, job_type, status, progress, next_cap, stage_label, step_current, step_total,
			entry_date, summary, detail, transcript, result, updated_at
		)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb, NOW())
		ON CONFLICT (job_id) DO UPDATE SET
			job_type = CASE WHEN EXCLUDED.job_type <> '' THEN EXCLUDED.job_type ELSE ai_jobs.job_type END,
			status = EXCLUDED.status,
			progress = GREATEST(ai_jobs.progress, EXCLUDED.progress),
			next_cap = EXCLUDED.next_cap,
			stage_label = CASE WHEN EXCLUDED.stage_label <> '' THEN EXCLUDED.stage_label ELSE ai_jobs.stage_label END,
			step_current = GREATEST(ai_jobs.step_current, EXCLUDED.step_current),
			step_total = EXCLUDED.step_total,
			entry_date = CASE WHEN EXCLUDED.entry_date <> '' THEN EXCLUDED.entry_date ELSE ai_jobs.entry_date END,
			summary = CASE WHEN EXCLUDED.summary <> '' THEN EXCLUDED.summary ELSE ai_jobs.summary END,
			detail = CASE WHEN EXCLUDED.detail <> '' THEN EXCLUDED.detail ELSE ai_jobs.detail END,
			transcript = CASE WHEN EXCLUDED.transcript <> '' THEN EXCLUDED.transcript ELSE ai_jobs.transcript END,
			result = CASE WHEN EXCLUDED.result::text <> '{}' THEN EXCLUDED.result ELSE ai_jobs.result END,
			updated_at = NOW()
	`, req.JobID, req.UserID, req.JobType, req.Status, req.Progress, req.NextCap, req.StageLabel,
		req.StepCurrent, req.StepTotal, req.EntryDate, req.Summary, req.Detail, req.Transcript, req.Result)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to persist job: "+err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleInternalGetJob(w http.ResponseWriter, r *http.Request) {
	jobID := r.PathValue("id")
	if jobID == "" {
		writeError(w, http.StatusBadRequest, "missing job id")
		return
	}
	var rec AIJobRecord
	var resBytes []byte
	err := s.db.QueryRow(r.Context(), `
		SELECT job_id, user_id, job_type, status, progress, next_cap, stage_label, step_current, step_total,
		       entry_date, summary, detail, transcript, result,
		       (EXTRACT(EPOCH FROM created_at) * 1000)::bigint
		FROM ai_jobs
		WHERE job_id = $1
	`, jobID).Scan(
		&rec.JobID, &rec.UserID, &rec.JobType, &rec.Status, &rec.Progress, &rec.NextCap, &rec.StageLabel,
		&rec.StepCurrent, &rec.StepTotal, &rec.EntryDate, &rec.Summary, &rec.Detail, &rec.Transcript, &resBytes, &rec.CreatedAtMs,
	)
	if err != nil {
		if err == pgx.ErrNoRows {
			writeError(w, http.StatusNotFound, "job not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to load job")
		return
	}
	rec.Result = json.RawMessage(resBytes)
	writeJSON(w, http.StatusOK, rec)
}

func (s *Server) handleInternalListActiveJobs(w http.ResponseWriter, r *http.Request) {
	userID := r.URL.Query().Get("user_id")
	if userID == "" {
		writeError(w, http.StatusBadRequest, "user_id required")
		return
	}
	rows, err := s.db.Query(r.Context(), `
		SELECT job_id, user_id, job_type, status, progress, next_cap, stage_label, step_current, step_total,
		       entry_date, summary, detail, transcript, result,
		       (EXTRACT(EPOCH FROM created_at) * 1000)::bigint
		FROM ai_jobs
		WHERE user_id = $1
		  AND status = 'processing'
		  AND updated_at > NOW() - INTERVAL '5 minutes'
		ORDER BY created_at DESC
		LIMIT 5
	`, userID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list active jobs")
		return
	}
	defer rows.Close()

	jobs := make([]AIJobRecord, 0)
	for rows.Next() {
		var rec AIJobRecord
		var resBytes []byte
		if err := rows.Scan(
			&rec.JobID, &rec.UserID, &rec.JobType, &rec.Status, &rec.Progress, &rec.NextCap, &rec.StageLabel,
			&rec.StepCurrent, &rec.StepTotal, &rec.EntryDate, &rec.Summary, &rec.Detail, &rec.Transcript, &resBytes, &rec.CreatedAtMs,
		); err == nil {
			rec.Result = json.RawMessage(resBytes)
			jobs = append(jobs, rec)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"jobs": jobs})
}
