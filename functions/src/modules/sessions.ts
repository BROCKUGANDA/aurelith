/**
 * Session revocation.
 *
 * `revokeSessions` is caller-only and revokes the caller's refresh tokens. It is
 * deliberately honest about the boundary: an already-issued ID token stays valid
 * until it expires (≤1 h), so "signed out everywhere" means no *new* tokens are
 * minted for the old sessions.
 */
import { z } from "zod";
import { Collections, getAdminAuth } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { appendAuditEvent } from "../lib/audit";
import { consumeRateLimit } from "../guards/rate-limit";

export const SESSION_REVOCATION_NOTE =
  "Refresh tokens revoked. The current ID token stays valid until it expires (≤1 hour).";

let revokeOverride: ((uid: string) => Promise<void>) | null = null;

/** Test seam: replace the Auth call (no Auth emulator in the test harness). */
export function setSessionRevokerForTests(
  revoker: ((uid: string) => Promise<void>) | null,
): void {
  revokeOverride = revoker;
}

export const revokeSessions = defineCallable(
  { timeoutSeconds: 30, consumeAppCheckToken: true },
  z.object({}).strict(),
  async ({ caller, correlationId, nowMs }) => {
    await consumeRateLimit({
      tier: "callable.write",
      uid: caller.uid,
      orgId: undefined,
      nowMs: Date.now(),
    });

    await (revokeOverride ?? ((uid: string) => getAdminAuth().revokeRefreshTokens(uid)))(caller.uid);

    await appendAuditEvent({
      actor: { uid: caller.uid, type: "user" },
      action: "user.sessions.revoked",
      targetPath: `${Collections.users}/${caller.uid}`,
      targetId: caller.uid,
      after: { revokedAtMs: nowMs },
      correlationId,
    });

    return { revokedAtMs: nowMs, note: SESSION_REVOCATION_NOTE };
  },
);
