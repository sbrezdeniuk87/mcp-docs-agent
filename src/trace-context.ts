// Trace ids travel from the client (agent run) to the server (tool call) in the
// request's `_meta`, so a server log line or audit row can be matched to the trace.
// Shared by both sides; pure.

/** `_meta` key: `{ traceId, toolCallId }`. */
export const TRACE_META_KEY = "docs-agent/trace";

export type TraceMeta = { traceId: string | null; toolCallId: string | null };

// Ids end up in logs and SQL params: accept only short, plain ids, so a client can't
// inject fake log fields or huge strings.
const SAFE_ID = /^[\w.:-]{1,128}$/;

function safeId(value: unknown): string | null {
  return typeof value === "string" && SAFE_ID.test(value) ? value : null;
}

export function traceFromMeta(meta: Record<string, unknown> | undefined): TraceMeta {
  const value = meta?.[TRACE_META_KEY];
  if (value === null || typeof value !== "object") return { traceId: null, toolCallId: null };
  const { traceId, toolCallId } = value as Record<string, unknown>;
  return { traceId: safeId(traceId), toolCallId: safeId(toolCallId) };
}
