/**
 * Legal holds.
 *
 * A hold is the one thing that outranks retention and deletion: a held user or
 * org is skipped by every purge path and both hard-delete jobs, and the skip is
 * counted in each run summary.
 *
 * Storage is dual on purpose:
 *   - `legal_holds/{scope}_{id}` is the authoritative record (reason, who, when);
 *   - `legalHold` is mirrored onto the org/user document so a daily job can decide
 *     with one read and rules can see it without a second lookup.
 */

import { z } from "zod";
import { Collections, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { AurelithError } from "../lib/errors";
import { documentIdSchema } from "../lib/validation";
import { readBoolean } from "../lib/values";
import { auditAdminAction } from "../admin/audit";

export const LEGAL_HOLD_SCOPES = ["user", "org"] as const;
export type LegalHoldScope = (typeof LEGAL_HOLD_SCOPES)[number];

const setHoldSchema = z
  .object({
    scope: z.enum(LEGAL_HOLD_SCOPES),
    id: documentIdSchema(),
    enabled: z.boolean(),
    reason: z.string().trim().min(3).max(500),
  })
  .strict();

export function legalHoldId(scope: LegalHoldScope, id: string): string {
  return `${scope}_${id}`;
}

/** Pure: only an explicitly enabled hold blocks deletion. */
export function isLegalHoldActive(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  return readBoolean((value as Record<string, unknown>)["enabled"]) === true;
}

export async function isHeld(scope: LegalHoldScope, id: string): Promise<boolean> {
  const snap = await getDb().collection(Collections.legalHolds).doc(legalHoldId(scope, id)).get();
  if (!snap.exists) return false;
  return isLegalHoldActive(snap.data() ?? {});
}

export const setLegalHold = defineCallable(
  { platformAdminOnly: true, consumeAppCheckToken: true, timeoutSeconds: 30 },
  setHoldSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const db = getDb();
    const holdRef = db.collection(Collections.legalHolds).doc(legalHoldId(data.scope, data.id));
    const targetRef =
      data.scope === "org"
        ? db.collection(Collections.organizations).doc(data.id)
        : db.collection(Collections.users).doc(data.id);
    const targetSnap = await targetRef.get();
    if (!targetSnap.exists) {
      throw new AurelithError("DOCUMENT_INVALID", `${data.scope} not found.`, {
        reason: "target_missing",
      });
    }

    const now = new Date(nowMs);
    const before = await holdRef.get();
    const previous = isLegalHoldActive(before.data());

    await db.runTransaction(async (tx) => {
      tx.set(
        holdRef,
        {
          holdId: holdRef.id,
          scope: data.scope,
          targetId: data.id,
          enabled: data.enabled,
          reason: data.reason,
          setBy: caller.uid,
          setAt: now,
          updatedAt: now,
        },
        { merge: true },
      );
      tx.set(
        targetRef,
        {
          legalHold: data.enabled ? { enabled: true, reason: data.reason, setAt: now, setBy: caller.uid } : null,
          updatedAt: now,
        },
        { merge: true },
      );
    });

    await auditAdminAction({
      actorUid: caller.uid,
      action: data.enabled ? "platform.legal_hold.set" : "platform.legal_hold.released",
      targetPath: `${Collections.legalHolds}/${holdRef.id}`,
      targetId: data.id,
      ...(data.scope === "org" ? { orgId: data.id } : {}),
      before: { enabled: previous },
      after: { enabled: data.enabled },
      correlationId,
      reason: data.reason,
      ...(ip === undefined ? {} : { ip }),
    });

    return { scope: data.scope, id: data.id, enabled: data.enabled, changed: previous !== data.enabled };
  },
);
