// Wraps MCP tool handlers so every call is written to the audit log, whatever client
// made it. No SQL here: the writer is injected (repository in prod, fake in tests).
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type {
  CallToolResult,
  ServerNotification,
  ServerRequest,
} from "@modelcontextprotocol/sdk/types.js";
import { redactSecrets, redactString, truncate } from "./redact.js";
import { approvalFromMeta, type ApprovalStatus } from "./tool-policy.js";

export type ToolExtra = RequestHandlerExtra<ServerRequest, ServerNotification>;

export type AuditEntry = {
  sessionId: string;
  toolName: string;
  /** Tool arguments with secrets masked and long strings truncated. */
  input: unknown;
  /** Start of the text the tool returned, masked. */
  resultSummary: string;
  isError: boolean;
  /** As reported by the client in `_meta`; `unknown` if it didn't say. */
  approvalStatus: ApprovalStatus;
  durationMs: number;
};

export type AuditWriter = (entry: AuditEntry) => Promise<void>;

export type ToolAuditorOptions = {
  write: AuditWriter;
  /** Used when the transport has no session id of its own (stdio: one process = one session). */
  fallbackSessionId: string;
  /** Injectable clock for tests. */
  now?: () => number;
  /** Called when writing the entry fails; defaults to console.error (stderr: stdout is MCP's). */
  onWriteError?: (error: unknown, entry: AuditEntry) => void;
};

const RESULT_SUMMARY_LENGTH = 500;
const INPUT_STRING_LENGTH = 1000;

export function createToolAuditor({
  write,
  fallbackSessionId,
  now = () => performance.now(),
  onWriteError = (error, entry) =>
    console.error(`Audit log write failed for ${entry.toolName}:`, error),
}: ToolAuditorOptions) {
  return function audited<Args>(
    toolName: string,
    handler: (args: Args, extra: ToolExtra) => Promise<CallToolResult>,
  ): (args: Args, extra: ToolExtra) => Promise<CallToolResult> {
    return async (args, extra) => {
      const startedAt = now();
      let result: CallToolResult;

      try {
        result = await handler(args, extra);
      } catch (error) {
        // Same shape the SDK would produce for a throwing handler, but now it is logged.
        const message = error instanceof Error ? error.message : String(error);
        result = {
          content: [{ type: "text", text: `Tool ${toolName} failed: ${message}` }],
          isError: true,
        };
      }

      const entry: AuditEntry = {
        sessionId: extra.sessionId ?? fallbackSessionId,
        toolName,
        input: redactSecrets(args, { maxStringLength: INPUT_STRING_LENGTH }),
        resultSummary: truncate(redactString(textOf(result)), RESULT_SUMMARY_LENGTH),
        isError: result.isError === true,
        approvalStatus: approvalFromMeta(extra._meta),
        durationMs: Math.max(0, Math.round(now() - startedAt)),
      };

      // The tool already ran: a broken audit log must not turn a successful write into
      // an error (the agent would retry it). Log the failure loudly instead.
      try {
        await write(entry);
      } catch (error) {
        onWriteError(error, entry);
      }

      return result;
    };
  };
}

function textOf(result: CallToolResult): string {
  return result.content
    .filter((item) => item.type === "text")
    .map((item) => item.text)
    .join("\n");
}
