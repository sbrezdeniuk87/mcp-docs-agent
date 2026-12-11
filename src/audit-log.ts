// Audit log repository: the only place with SQL for agent_audit_log.
import { pool } from "./db.js";
import type { AuditEntry } from "./tool-audit.js";

export async function insertAuditEntry(entry: AuditEntry): Promise<void> {
  // input is serialized explicitly: pg would turn a top-level JS array into a
  // Postgres array instead of JSON.
  await pool.query(
    `INSERT INTO agent_audit_log
       (session_id, tool_name, input, result_summary, is_error, approval_status, duration_ms,
        trace_id, tool_call_id)
     VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7, $8, $9)`,
    [
      entry.sessionId,
      entry.toolName,
      JSON.stringify(entry.input ?? null),
      entry.resultSummary,
      entry.isError,
      entry.approvalStatus,
      entry.durationMs,
      entry.traceId,
      entry.toolCallId,
    ],
  );
}
