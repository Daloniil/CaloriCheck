-- 011: Daily Pro Nutrition & Progress Reports (strictly 1 per user per local day)

CREATE TABLE IF NOT EXISTS daily_pro_reports (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    report_date DATE NOT NULL,
    content TEXT NOT NULL,
    metrics JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, report_date)
);

CREATE INDEX IF NOT EXISTS idx_daily_pro_reports_user_date
    ON daily_pro_reports (user_id, report_date DESC);

INSERT INTO schema_migrations (version) VALUES ('011_daily_pro_reports')
ON CONFLICT (version) DO NOTHING;
