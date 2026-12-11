import { describe, expect, it } from "vitest";
import { REDACTED, isSensitiveKey, redactSecrets, redactString, truncate } from "../redact.js";

describe("redactString", () => {
  it.each([
    ["mail me at jane.doe+hr@example.co.uk please", "mail me at [REDACTED_EMAIL] please"],
    ["key sk-ant-api03-AbCdEf0123456789xyz end", "key [REDACTED_API_KEY] end"],
    ["key sk-proj1234567890abcdefXYZ", "key [REDACTED_API_KEY]"],
    ["aws AKIAIOSFODNN7EXAMPLE", "aws [REDACTED_AWS_KEY]"],
    ["gh ghp_abcdefghijklmnopqrstuvwxyz0123", "gh [REDACTED_GITHUB_TOKEN]"],
    ["Authorization: Bearer abc.def-123", "Authorization: Bearer [REDACTED]"],
    ["jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig_part-1", "jwt [REDACTED_JWT]"],
    [
      "DATABASE_URL=postgres://app:s3cr3t@localhost:5432/docs",
      "DATABASE_URL=postgres://app:[REDACTED]@localhost:5432/docs",
    ],
  ])("masks %s", (input, expected) => {
    expect(redactString(input)).toBe(expected);
  });

  it("leaves ordinary text alone", () => {
    const text = "Employees get 26 vacation days; see vacation-policy.md, section 2.";
    expect(redactString(text)).toBe(text);
  });
});

describe("isSensitiveKey", () => {
  it.each(["password", "apiKey", "api_key", "ACCESS-TOKEN", "clientSecret", "credentials"])(
    "treats %s as sensitive",
    (key) => expect(isSensitiveKey(key)).toBe(true),
  );

  it.each(["doc_id", "content", "query", "maxTokens", "k"])("treats %s as ordinary", (key) =>
    expect(isSensitiveKey(key)).toBe(false),
  );
});

describe("truncate", () => {
  it("keeps short text and marks cut text", () => {
    expect(truncate("abc", 5)).toBe("abc");
    expect(truncate("abcdefgh", 3)).toBe("abc… [truncated 5 chars]");
  });
});

describe("redactSecrets", () => {
  it("masks nested values by key and by pattern without mutating the input", () => {
    const input = {
      doc_id: "contacts.md",
      content: "Ask bob@corp.com",
      auth: { password: "hunter2", list: ["ok", "sk-ant-0123456789abcdefXYZ"] },
      k: 5,
      draft: null,
    };
    const copy = structuredClone(input);

    expect(redactSecrets(input)).toEqual({
      doc_id: "contacts.md",
      content: "Ask [REDACTED_EMAIL]",
      auth: { password: REDACTED, list: ["ok", "[REDACTED_API_KEY]"] },
      k: 5,
      draft: null,
    });
    expect(input).toEqual(copy);
  });

  it("truncates long strings after masking", () => {
    const result = redactSecrets({ content: "x".repeat(20) }, { maxStringLength: 10 });
    expect(result).toEqual({ content: "xxxxxxxxxx… [truncated 10 chars]" });
  });
});
