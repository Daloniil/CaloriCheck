-- 008: AI security strikes & temporary LLM bans

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS llm_banned_until TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS llm_ban_reason TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS user_security_events (
    id BIGSERIAL PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    event_type TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    input_snippet TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_security_events_user_created
    ON user_security_events (user_id, created_at DESC);

INSERT INTO schema_migrations (version) VALUES ('008_ai_security_bans')
ON CONFLICT (version) DO NOTHING;
