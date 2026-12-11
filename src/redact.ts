// Masks obvious secrets and PII before tool inputs/results are written to the audit log.
// Best effort, regex based: it catches common shapes, not every possible secret.

export const REDACTED = "[REDACTED]";

/**
 * Values under these keys are masked whole, whatever they look like. Keys are
 * compared by suffix after normalizing (apiKey, api_key, ACCESS-TOKEN), so
 * `accessToken` is masked but `maxTokens` is not.
 */
const SENSITIVE_KEY_SUFFIXES = [
  "password",
  "passwd",
  "secret",
  "token",
  "apikey",
  "authorization",
  "credential",
  "credentials",
  "privatekey",
];

export function isSensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[-_]/g, "");
  return SENSITIVE_KEY_SUFFIXES.some((suffix) => normalized.endsWith(suffix));
}

/** Order matters: specific key formats before the generic ones. */
const SECRET_PATTERNS: { pattern: RegExp; replacement: string }[] = [
  // Credentials inside connection strings: postgres://user:password@host
  { pattern: /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@]+@/gi, replacement: `$1${REDACTED}@` },
  // Anthropic / OpenAI-style keys
  { pattern: /\bsk-(?:ant-)?[A-Za-z0-9_-]{16,}/g, replacement: "[REDACTED_API_KEY]" },
  // AWS access key id
  { pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, replacement: "[REDACTED_AWS_KEY]" },
  // GitHub tokens
  {
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g,
    replacement: "[REDACTED_GITHUB_TOKEN]",
  },
  // JWT
  { pattern: /\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, replacement: "[REDACTED_JWT]" },
  // Authorization: Bearer <token>
  { pattern: /\bBearer\s+[\w.~+/-]+=*/gi, replacement: `Bearer ${REDACTED}` },
  // E-mail addresses (PII)
  { pattern: /[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}/gi, replacement: "[REDACTED_EMAIL]" },
];

export function redactString(text: string): string {
  return SECRET_PATTERNS.reduce(
    (result, { pattern, replacement }) => result.replace(pattern, replacement),
    text,
  );
}

/** Cuts long text so the log doesn't duplicate whole documents. */
export function truncate(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength)}… [truncated ${text.length - maxLength} chars]`;
}

export type RedactOptions = {
  /** Strings longer than this are truncated after masking. */
  maxStringLength?: number;
};

/**
 * Returns a deep copy of a JSON-like value with secrets masked: values under
 * sensitive keys are replaced whole, every other string is scanned for secret
 * patterns. Does not mutate the input.
 */
export function redactSecrets(
  value: unknown,
  { maxStringLength = 1000 }: RedactOptions = {},
): unknown {
  const walk = (current: unknown): unknown => {
    if (typeof current === "string") return truncate(redactString(current), maxStringLength);
    if (Array.isArray(current)) return current.map(walk);
    if (current !== null && typeof current === "object") {
      return Object.fromEntries(
        Object.entries(current).map(([key, inner]) => [
          key,
          isSensitiveKey(key) ? REDACTED : walk(inner),
        ]),
      );
    }
    return current;
  };

  return walk(value);
}
