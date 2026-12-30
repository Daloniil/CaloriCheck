-- 007: Remove unused service_logs table and indexes to eliminate DB write overhead

DROP TABLE IF EXISTS service_logs CASCADE;

INSERT INTO schema_migrations (version) VALUES ('007_drop_service_logs')
ON CONFLICT (version) DO NOTHING;
