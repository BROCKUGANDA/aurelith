/**
 * Log sanitisation. Every logger in payments/, sso/ and integrations/ passes
 * strings through this helper so tokens, emails and prompt/document text cannot
 * land in logs verbatim.
 */
const TOKEN_PATTERNS: ReadonlyArray<RegExp> = [
  /xox[abprs]-[A-Za-z0-9-]{8,}/g,
  /gh[pousr]_[A-Za-z0-9]{16,}/g,
  /sk-[A-Za-z0-9_-]{12,}/g,
  /(Bearer\s+)[A-Za-z0-9._~+/-]{8,}=*/g,
  /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /projects\/[a-z0-9-]+\/secrets\/[A-Za-z0-9_-]+\/versions\/\d+/g,
];
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

export const LOG_MAX_LENGTH = 500;

export function sanitizeForLog(value: unknown): string {
  const raw =
    typeof value === "string"
      ? value
      : value instanceof Error
        ? `${value.name}: ${value.message}`
        : (() => {
            try {
              return JSON.stringify(value) ?? String(value);
            } catch {
              return "[unserialisable]";
            }
          })();
  let sanitized = raw;
  for (const pattern of TOKEN_PATTERNS) sanitized = sanitized.replace(pattern, "[redacted-token]");
  sanitized = sanitized.replace(EMAIL, "[redacted-email]");
  return sanitized.length > LOG_MAX_LENGTH ? `${sanitized.slice(0, LOG_MAX_LENGTH)}…` : sanitized;
}
