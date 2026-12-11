import { describe, expect, it } from "vitest";
import { createToolAuditor, type AuditEntry, type ToolExtra } from "../tool-audit.js";
import { APPROVAL_META_KEY } from "../tool-policy.js";
import { TRACE_META_KEY } from "../trace-context.js";
import { requestContext } from "../request-context.js";

// Fake clock: every call advances 7 ms, so durationMs is deterministic.
function fakeClock() {
  let t = 0;
  return () => (t += 7);
}

function setup(write?: (entry: AuditEntry) => Promise<void>) {
  const entries: AuditEntry[] = [];
  const writeErrors: unknown[] = [];
  const audited = createToolAuditor({
    write: write ?? (async (entry) => void entries.push(entry)),
    fallbackSessionId: "proc-1",
    now: fakeClock(),
    onWriteError: (error) => writeErrors.push(error),
  });
  return { audited, entries, writeErrors };
}

const extra = (fields: Partial<ToolExtra> = {}) => fields as ToolExtra;
const text = (t: string, isError = false) => ({
  content: [{ type: "text" as const, text: t }],
  ...(isError ? { isError: true } : {}),
});

describe("createToolAuditor", () => {
  it("returns the handler's result and logs the call", async () => {
    const { audited, entries } = setup();
    const tool = audited("search_docs", async ({ query }: { query: string }) =>
      text(`hit ${query}`),
    );

    const result = await tool(
      { query: "vacation" },
      extra({ _meta: { [APPROVAL_META_KEY]: "not_required" } }),
    );

    expect(result).toEqual(text("hit vacation"));
    expect(entries).toEqual([
      {
        sessionId: "proc-1",
        toolName: "search_docs",
        input: { query: "vacation" },
        resultSummary: "hit vacation",
        isError: false,
        approvalStatus: "not_required",
        durationMs: 7,
        traceId: null,
        toolCallId: null,
      },
    ]);
  });

  it("uses the transport session id when there is one, and unknown approval without _meta", async () => {
    const { audited, entries } = setup();
    const tool = audited("read_doc_contents", async () => text("Document x not found", true));

    await tool({}, extra({ sessionId: "http-42" }));

    expect(entries[0]).toMatchObject({
      sessionId: "http-42",
      isError: true,
      approvalStatus: "unknown",
    });
  });

  it("masks secrets in the input and the result before writing", async () => {
    const { audited, entries } = setup();
    const tool = audited("create_doc", async () => text("Created for ops@corp.com"));

    await tool({ doc_id: "keys.md", content: "token sk-ant-0123456789abcdefXYZ" }, extra());

    expect(entries[0]!.input).toEqual({ doc_id: "keys.md", content: "token [REDACTED_API_KEY]" });
    expect(entries[0]!.resultSummary).toBe("Created for [REDACTED_EMAIL]");
  });

  it("logs a throwing handler and turns it into an error result", async () => {
    const { audited, entries } = setup();
    const tool = audited("edit_document", async () => {
      throw new Error("connection refused");
    });

    const result = await tool({ doc_id: "a.md" }, extra());

    expect(result).toEqual(text("Tool edit_document failed: connection refused", true));
    expect(entries[0]).toMatchObject({ toolName: "edit_document", isError: true });
  });

  it("still returns the result when the audit write fails", async () => {
    const { audited, writeErrors } = setup(async () => {
      throw new Error("db down");
    });
    const tool = audited("create_doc", async () => text("Created a.md"));

    const result = await tool({ doc_id: "a.md" }, extra());

    expect(result).toEqual(text("Created a.md"));
    expect(writeErrors).toHaveLength(1);
  });

  it("records trace ids from _meta and exposes them to code inside the call", async () => {
    const { audited, entries } = setup();
    const seenInside: unknown[] = [];
    const tool = audited("search_docs", async () => {
      seenInside.push(requestContext.getStore());
      return text("ok");
    });

    await tool(
      {},
      extra({ _meta: { [TRACE_META_KEY]: { traceId: "abc123", toolCallId: "toolu_1" } } }),
    );

    expect(seenInside).toEqual([{ traceId: "abc123", toolCallId: "toolu_1", tool: "search_docs" }]);
    expect(entries[0]).toMatchObject({ traceId: "abc123", toolCallId: "toolu_1" });
    expect(requestContext.getStore()).toBeUndefined();
  });

  it("calls onEntry for every finished call", async () => {
    const seen: string[] = [];
    const audited = createToolAuditor({
      write: async () => {},
      fallbackSessionId: "p",
      onEntry: (entry) => seen.push(entry.toolName),
    });

    await audited("read_doc_contents", async () => text("x"))({}, extra());

    expect(seen).toEqual(["read_doc_contents"]);
  });
});
