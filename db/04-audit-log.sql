-- Every tool call the server executed, whatever client made it.
-- Idempotent, so it can be applied to an existing database without wiping the volume:
--   docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < db/04-audit-log.sql
CREATE TABLE IF NOT EXISTS agent_audit_log (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- MCP session id for HTTP transports, one id per server process for stdio.
  session_id TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  -- Tool arguments, secrets masked and long strings truncated before insert.
  input JSONB NOT NULL,
  result_summary TEXT NOT NULL,
  is_error BOOLEAN NOT NULL,
  -- Reported by the client in the request's _meta; the server cannot verify it.
  approval_status TEXT NOT NULL
    CHECK (approval_status IN ('auto', 'not_required', 'approved', 'denied', 'unknown')),
  duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0)
  -- No FK to documents: the log must outlive deleted documents.
);

CREATE INDEX IF NOT EXISTS agent_audit_log_created_at_idx ON agent_audit_log (created_at DESC);
CREATE INDEX IF NOT EXISTS agent_audit_log_session_idx ON agent_audit_log (session_id, created_at);
