import { describe, expect, it } from "vitest";
import { APPROVAL_META_KEY, approvalFromMeta, needsApproval } from "../tool-policy.js";

describe("needsApproval", () => {
  it("skips approval only for tools explicitly declared read-only", () => {
    expect(needsApproval({ annotations: { readOnlyHint: true } })).toBe(false);
  });

  it("requires approval for destructive tools", () => {
    expect(needsApproval({ annotations: { readOnlyHint: false, destructiveHint: true } })).toBe(
      true,
    );
  });

  it("requires approval for writes that are not destructive (create_doc)", () => {
    expect(needsApproval({ annotations: { readOnlyHint: false, destructiveHint: false } })).toBe(
      true,
    );
  });

  it("fails closed: no annotations, no readOnlyHint, or an unknown tool need approval", () => {
    expect(needsApproval({})).toBe(true);
    expect(needsApproval({ annotations: { idempotentHint: true } })).toBe(true);
    expect(needsApproval(undefined)).toBe(true);
  });
});

describe("approvalFromMeta", () => {
  it("reads a known status", () => {
    expect(approvalFromMeta({ [APPROVAL_META_KEY]: "approved" })).toBe("approved");
  });

  it("returns unknown for missing or invalid values", () => {
    expect(approvalFromMeta(undefined)).toBe("unknown");
    expect(approvalFromMeta({})).toBe("unknown");
    expect(approvalFromMeta({ [APPROVAL_META_KEY]: "yes please" })).toBe("unknown");
    expect(approvalFromMeta({ [APPROVAL_META_KEY]: 1 })).toBe("unknown");
  });
});
