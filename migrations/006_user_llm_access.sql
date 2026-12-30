-- 006: Per-user LLM access control & observability indexes for admin dashboard

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS llm_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS llm_disabled_reason TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS llm_updated_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_llm_traces_user_started
    ON llm_traces (user_id, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_service_logs_user_created
    ON service_logs (user_id, created_at DESC);

INSERT INTO schema_migrations (version) VALUES ('006_user_llm_access')
ON CONFLICT (version) DO NOTHING;
