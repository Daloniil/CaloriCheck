-- 012: Add period_days (7, 14, 30) to daily_pro_reports for multi-period analysis & journal comparison

ALTER TABLE daily_pro_reports
    ADD COLUMN IF NOT EXISTS period_days INT NOT NULL DEFAULT 14 CHECK (period_days IN (7, 14, 30));

INSERT INTO schema_migrations (version) VALUES ('012_daily_report_period')
ON CONFLICT (version) DO NOTHING;
