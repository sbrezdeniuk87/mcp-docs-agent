-- Links audit rows to the agent run (trace) and the model's tool_use id, so a tool
-- call can be followed from the Langfuse trace to the server log and the audit log.
-- Idempotent; apply to an existing database with:
--   docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < db/05-audit-log-trace-ids.sql
ALTER TABLE agent_audit_log ADD COLUMN IF NOT EXISTS trace_id TEXT;
ALTER TABLE agent_audit_log ADD COLUMN IF NOT EXISTS tool_call_id TEXT;

CREATE INDEX IF NOT EXISTS agent_audit_log_trace_idx ON agent_audit_log (trace_id);
