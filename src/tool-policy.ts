// Human-in-the-loop policy, shared by the client (asks for approval) and the server
// (records what the client reported). Pure: no I/O, no SDK runtime imports.
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";

/**
 * How a tool call was authorized:
 * - `auto`: the caller has no approver (evals, scripts), the call ran unchecked;
 * - `not_required`: an approver exists, but the tool is read-only;
 * - `approved` / `denied`: a human was asked;
 * - `unknown`: the server got no (or an invalid) status, e.g. from a third-party client.
 */
export type ApprovalStatus = "auto" | "not_required" | "approved" | "denied" | "unknown";

/** `_meta` key the client uses to tell the server how a call was approved. */
export const APPROVAL_META_KEY = "docs-agent/approval";

const KNOWN_STATUSES: readonly ApprovalStatus[] = [
  "auto",
  "not_required",
  "approved",
  "denied",
  "unknown",
];

/**
 * Whether a human has to approve a call to this tool.
 *
 * Fail closed: annotations are hints from a server we may not trust, so only an
 * explicit `readOnlyHint: true` skips approval. A tool without annotations, or one
 * the client doesn't know at all (`undefined`), needs approval.
 */
export function needsApproval(tool: { annotations?: ToolAnnotations } | undefined): boolean {
  return tool?.annotations?.readOnlyHint !== true;
}

/** Reads the client-reported approval status from a request's `_meta`. */
export function approvalFromMeta(meta: Record<string, unknown> | undefined): ApprovalStatus {
  const value = meta?.[APPROVAL_META_KEY];
  return KNOWN_STATUSES.includes(value as ApprovalStatus) ? (value as ApprovalStatus) : "unknown";
}
