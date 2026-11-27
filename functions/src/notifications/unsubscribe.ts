/** Signed, expiring digest unsubscribe tokens. */
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { defineCallable } from "../lib/callable";
import { Collections, getDb } from "../lib/firebase";
import { AurelithError } from "../lib/errors";

const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const tokenSchema = z.object({
  token: z.string().trim().min(32).max(512).regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/),
}).strict();

function secret(): string | null {
  const value = process.env["AURELITH_INVITE_SIGNING_SECRET"]?.trim();
  return value !== undefined && value.length >= 32 ? value : null;
}

function signature(payload: string, key: string): string {
  return createHmac("sha256", key).update(payload).digest("base64url");
}

export function createDigestUnsubscribeToken(uid: string, nowMs: number): string | null {
  const key = secret();
  if (key === null) return null;
  const payload = Buffer.from(JSON.stringify({ uid, exp: nowMs + TOKEN_TTL_MS }), "utf8").toString("base64url");
  return `${payload}.${signature(payload, key)}`;
}

export function verifyDigestUnsubscribeToken(token: string, nowMs: number): string | null {
  const key = secret();
  if (key === null) return null;
  const [payload, provided] = token.split(".");
  if (payload === undefined || provided === undefined) return null;
  const expected = signature(payload, key);
  const providedBytes = Buffer.from(provided);
  const expectedBytes = Buffer.from(expected);
  if (providedBytes.length !== expectedBytes.length || !timingSafeEqual(providedBytes, expectedBytes)) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (typeof parsed !== "object" || parsed === null || !("uid" in parsed) || !("exp" in parsed)) return null;
    if (typeof parsed["uid"] !== "string" || parsed["uid"].length === 0 || parsed["uid"].length > 128) return null;
    if (typeof parsed["exp"] !== "number" || !Number.isFinite(parsed["exp"]) || parsed["exp"] <= nowMs) return null;
    return parsed["uid"];
  } catch {
    return null;
  }
}

export const unsubscribeNotificationDigest = defineCallable(
  { timeoutSeconds: 20, allowUnauthenticated: true },
  tokenSchema,
  async ({ data, nowMs }) => {
     const uid = verifyDigestUnsubscribeToken(data.token, nowMs);
     if (uid === null) {
      throw new AurelithError("AUTH_DENIED", "This unsubscribe link is invalid or expired.");
     }
     const userRef = getDb().collection(Collections.users).doc(uid);
     const user = await userRef.get();
     if (!user.exists) return { unsubscribed: true };
    const stored = user.get("notificationPrefs");
    if (typeof stored === "object" && stored !== null && !Array.isArray(stored)) {
      const next: Record<string, unknown> = {};
      for (const [category, entry] of Object.entries(stored)) {
        next[category] = typeof entry === "object" && entry !== null && !Array.isArray(entry)
          ? { ...entry, digest: false }
          : entry;
      }
       await userRef.update({ notificationPrefs: next, updatedAt: new Date(nowMs) });
     }
  },
);
