import { describe, expect, it } from "vitest";
import { TRACE_META_KEY, traceFromMeta } from "../trace-context.js";

describe("traceFromMeta", () => {
  it("reads both ids", () => {
    expect(
      traceFromMeta({ [TRACE_META_KEY]: { traceId: "0af7651916cd43dd", toolCallId: "toolu_01A" } }),
    ).toEqual({ traceId: "0af7651916cd43dd", toolCallId: "toolu_01A" });
  });

  it("returns nulls when the client sent nothing", () => {
    expect(traceFromMeta(undefined)).toEqual({ traceId: null, toolCallId: null });
    expect(traceFromMeta({})).toEqual({ traceId: null, toolCallId: null });
    expect(traceFromMeta({ [TRACE_META_KEY]: "abc" })).toEqual({ traceId: null, toolCallId: null });
  });

  it("drops ids that are not short plain strings (log injection, huge values)", () => {
    expect(
      traceFromMeta({
        [TRACE_META_KEY]: { traceId: 'x" level=error msg="fake', toolCallId: "a".repeat(200) },
      }),
    ).toEqual({ traceId: null, toolCallId: null });
    expect(traceFromMeta({ [TRACE_META_KEY]: { traceId: 42, toolCallId: "ok-1" } })).toEqual({
      traceId: null,
      toolCallId: "ok-1",
    });
  });
});
