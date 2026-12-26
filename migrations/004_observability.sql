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
