-- Multi-tenant persistent agent memory table (PostgreSQL)
CREATE TABLE IF NOT EXISTS agent_memories (
    id UUID PRIMARY KEY,
    tenant_id VARCHAR(64) NOT NULL,
    user_id VARCHAR(64) NOT NULL,
    session_id VARCHAR(128) NOT NULL,
    memory_type VARCHAR(32) NOT NULL CHECK (memory_type IN ('profile', 'fact', 'experience', 'task')),
    content TEXT NOT NULL,
    importance SMALLINT NOT NULL DEFAULT 50 CHECK (importance BETWEEN 0 AND 100),
    confidence NUMERIC(4, 3) NOT NULL DEFAULT 0.800 CHECK (confidence BETWEEN 0 AND 1),
    tags JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_agent_memories_tenant_user
    ON agent_memories (tenant_id, user_id, memory_type);

CREATE INDEX IF NOT EXISTS idx_agent_memories_expiration
    ON agent_memories (expires_at) WHERE expires_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_agent_memories_content_fts
    ON agent_memories USING GIN (to_tsvector('simple', content));
