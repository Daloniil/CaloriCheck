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
