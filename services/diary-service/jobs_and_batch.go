package main

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
)

type AIJobRecord struct {
	JobID       string          `json:"job_id"`
	UserID      string          `json:"user_id,omitempty"`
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
			status TEXT NOT NULL DEFAULT 'processing',
			progress INT NOT NULL DEFAULT 0,
			next_cap INT NOT NULL DEFAULT 15,
			stage_label TEXT NOT NULL DEFAULT '',
			step_current INT NOT NULL DEFAULT 1,
			step_total INT NOT NULL DEFAULT 6,
			entry_date TEXT NOT NULL DEFAULT '',
			summary TEXT NOT NULL DEFAULT '',
			detail TEXT NOT NULL DEFAULT '',
			transcript TEXT NOT NULL DEFAULT '',
			result JSONB NOT NULL DEFAULT '{}'::jsonb,
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		);
		CREATE INDEX IF NOT EXISTS idx_ai_jobs_updated_at ON ai_jobs (updated_at DESC);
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
	if req.Status == "" {
		req.Status = "processing"
	}
	if len(req.Result) == 0 {
		req.Result = json.RawMessage(`{}`)
	}

	_, err := s.db.Exec(r.Context(), `
		INSERT INTO ai_jobs (
			job_id, user_id, status, progress, next_cap, stage_label, step_current, step_total,
			entry_date, summary, detail, transcript, result, updated_at
		)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, NOW())
		ON CONFLICT (job_id) DO UPDATE SET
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
	`, req.JobID, req.UserID, req.Status, req.Progress, req.NextCap, req.StageLabel,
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
		SELECT job_id, user_id, status, progress, next_cap, stage_label, step_current, step_total,
		       entry_date, summary, detail, transcript, result
		FROM ai_jobs
		WHERE job_id = $1
	`, jobID).Scan(
		&rec.JobID, &rec.UserID, &rec.Status, &rec.Progress, &rec.NextCap, &rec.StageLabel,
		&rec.StepCurrent, &rec.StepTotal, &rec.EntryDate, &rec.Summary, &rec.Detail, &rec.Transcript, &resBytes,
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

// ---- Buffered Batch Log Writer (flushes up to 50 logs every 1s via pgx.CopyFrom) ----

var serviceLogBuffer = make(chan ServiceLogEntry, 1024)

func (s *Server) startBatchLogWriter() {
	go func() {
		ticker := time.NewTicker(1 * time.Second)
		defer ticker.Stop()
		batch := make([]ServiceLogEntry, 0, 64)

		flush := func() {
			if len(batch) == 0 {
				return
			}
			rows := make([][]any, 0, len(batch))
			for _, e := range batch {
				meta := e.Metadata
				if len(meta) == 0 {
					meta = json.RawMessage(`{}`)
				}
				rows = append(rows, []any{
					e.Service, e.Level, e.Message, e.Method, e.Path,
					e.StatusCode, e.DurationMs, e.UserID, e.TraceID, string(meta),
				})
			}
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			_, err := s.db.CopyFrom(
				ctx,
				pgx.Identifier{"service_logs"},
				[]string{"service", "level", "message", "method", "path", "status_code", "duration_ms", "user_id", "trace_id", "metadata"},
				pgx.CopyFromRows(rows),
			)
			cancel()
			if err != nil {
				log.Printf("batch log flush error (%d rows): %v", len(rows), err)
			}
			batch = batch[:0]
		}

		for {
			select {
			case entry := <-serviceLogBuffer:
				batch = append(batch, entry)
				if len(batch) >= 50 {
					flush()
				}
			case <-ticker.C:
				flush()
			}
		}
	}()
}

func enqueueServiceLog(entry ServiceLogEntry) {
	select {
	case serviceLogBuffer <- entry:
	default:
		// Drop only if buffer completely saturated (>1024 pending logs/sec)
	}
}
