/**
 * Narrowing readers for values coming out of Firestore / RPC payloads.
 *
 * Firestore documents are `DocumentData` (`{[key: string]: unknown}`), so every
 * field read is untrusted. These helpers keep the narrowing in one place instead
 * of sprinkling unchecked `as` casts through domain code.
 */

export function readString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function readNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function readBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

/** Epoch millis from a Firestore Timestamp, a Date, or a numeric field. */
export function readMillis(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value instanceof Date) return value.getTime();
  if (typeof value === "object" && value !== null && "toMillis" in value) {
    const toMillis = value.toMillis;
    if (typeof toMillis === "function") {
      const millis: unknown = toMillis.call(value);
      return typeof millis === "number" ? millis : undefined;
    }
  }
  return undefined;
}

export function isNotFoundError(value: unknown): boolean {
  if (typeof value !== "object" || value === null || !("code" in value)) return false;
  const code: unknown = value.code;
  return code === 5 || code === "not-found";
}

/** Converts a bigint-backed decimal string without silent precision loss. */
export function readBigIntDecimal(value: unknown): bigint | undefined {
  if (typeof value === "bigint") return value;
  if (typeof value !== "string" || !/^-?[0-9]{1,40}$/.test(value.trim())) return undefined;
  return BigInt(value.trim());
}
