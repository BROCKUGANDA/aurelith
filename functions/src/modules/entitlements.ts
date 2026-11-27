/**
 * Entitlement callables.
 *
 * Reads are server-authoritative and membership-gated. Writes are
 * platform-admin-only and atomic with their audit record: a grant that cannot be
 * audited does not happen. Nothing client-supplied ever becomes a grant.
 */

import { z } from "zod";
import { Collections, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { readAuditTail, writeAuditEvent } from "../lib/audit";
import { AurelithError } from "../lib/errors";
import { documentIdSchema } from "../lib/validation";
import { evaluateEntitlement, requireMember } from "../lib/authz";

const entitlementKeySchema = z
  .string()
  .trim()
  .regex(/^[a-z][a-z0-9]*(?:[._][a-z0-9]+){0,5}$/, "must look like 'agents.basic'")
  .max(64);

const checkEntitlementSchema = z
  .object({
    orgId: documentIdSchema().optional(),
    key: entitlementKeySchema,
    units: z.number().int().min(1).max(1_000_000).default(1),
  })
  .strict();

const grantEntitlementSchema = z
  .object({
    orgId: documentIdSchema().optional(),
    uid: documentIdSchema().optional(),
    key: entitlementKeySchema,
    // Absolute epoch millis, validated against "now" below; avoids timezone drift.
    expiresAtMs: z.number().int().positive().optional(),
    quotaRemaining: z.number().int().min(0).max(1_000_000_000).optional(),
    source: z.enum(["manual", "plan", "promotion", "support"]).default("manual"),
    reason: z.string().trim().min(3).max(500),
  })
  .strict()
  .refine((value) => (value.orgId === undefined) !== (value.uid === undefined), {
    message: "exactly one of orgId or uid is required",
  });

const revokeEntitlementSchema = z
  .object({
    entitlementId: documentIdSchema(),
    reason: z.string().trim().min(3).max(500),
  })
  .strict();

export const checkEntitlement = defineCallable(
  { timeoutSeconds: 20 },
  checkEntitlementSchema,
  async ({ caller, data, authz, nowMs }) => {
    if (data.orgId !== undefined) {
      requireMember(caller, data.orgId);
    }

    const records =
      data.orgId !== undefined
        ? await authz.getEntitlementsForOrg(data.orgId)
        : await authz.getEntitlementsForUser(caller.uid);

    const verdict = evaluateEntitlement(records, { key: data.key, units: data.units }, nowMs);
    return {
      key: data.key,
      scope: data.orgId !== undefined ? ("org" as const) : ("user" as const),
      allowed: verdict.allowed,
      reason: verdict.reason,
      quotaRemaining: verdict.entitlement?.quotaRemaining ?? null,
      expiresAtMs: verdict.entitlement?.expiresAtMs ?? null,
      checkedAtMs: nowMs,
    };
  },
);

export const grantEntitlement = defineCallable(
  {
    platformAdminOnly: true,
    consumeAppCheckToken: true,
    timeoutSeconds: 30,
  },
  grantEntitlementSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    if (data.expiresAtMs !== undefined && data.expiresAtMs <= nowMs) {
      throw new AurelithError("DOCUMENT_INVALID", "expiresAtMs must be in the future.", {
        reason: "expiry_in_past",
      });
    }

    const db = getDb();
    if (data.expiresAtMs !== undefined) {
      // Admin-supplied expiry is bounded server-side: future, ≤366 days.
      if (data.expiresAtMs <= nowMs || data.expiresAtMs > nowMs + 366 * 24 * 60 * 60 * 1000) {
        throw new AurelithError("DOCUMENT_INVALID", "Entitlement expiry is out of bounds.", {
          reason: "expiry_out_of_bounds",
        });
      }
    }
    const entitlementRef = db.collection(Collections.entitlements).doc();
    const now = new Date(nowMs);
    const document = {
      key: data.key,
      scope: data.orgId === undefined ? ("user" as const) : ("org" as const),
      orgId: data.orgId ?? null,
      uid: data.uid ?? null,
      status: "active" as const,
      source: data.source,
      ...(data.expiresAtMs === undefined
        ? {}
        : { expiresAtMs: data.expiresAtMs, expiresAt: new Date(data.expiresAtMs) }),
      ...(data.quotaRemaining === undefined ? {} : { quotaRemaining: data.quotaRemaining }),
      grantedBy: caller.uid,
      grantedAt: now,
      createdAt: now,
      updatedAt: now,
    };

    await db.runTransaction(async (tx) => {
      // Reads must precede writes inside a Firestore transaction.
      const auditTail = await readAuditTail(tx, data.orgId);
      tx.create(entitlementRef, { entitlementId: entitlementRef.id, ...document });
      writeAuditEvent(tx, {
        ...(data.orgId === undefined ? {} : { orgId: data.orgId }),
        actor: { uid: caller.uid, type: "platform_admin" },
        action: "entitlement.granted",
        targetPath: `${Collections.entitlements}/${entitlementRef.id}`,
        targetId: entitlementRef.id,
        after: {
          key: data.key,
          scope: document.scope,
          scopeTarget: data.orgId ?? data.uid ?? null,
          expiresAtMs: data.expiresAtMs ?? null,
          quotaRemaining: data.quotaRemaining ?? null,
        },
        correlationId,
        ...(ip === undefined ? {} : { ip }),
        metadata: { reason: data.reason },
      }, auditTail);
    });

    return { entitlementId: entitlementRef.id, key: data.key, status: "active" as const };
  },
);

export const revokeEntitlement = defineCallable(
  {
    platformAdminOnly: true,
    consumeAppCheckToken: true,
    timeoutSeconds: 30,
  },
  revokeEntitlementSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const db = getDb();
    const entitlementRef = db.collection(Collections.entitlements).doc(data.entitlementId);
    const now = new Date(nowMs);

    const revoked = await db.runTransaction(async (tx) => {
      const snap = await tx.get(entitlementRef);
      if (!snap.exists) {
        throw new AurelithError("DOCUMENT_INVALID", "Entitlement not found.", {
          reason: "entitlement_missing",
        });
      }
      const currentStatus: unknown = snap.get("status");
      if (currentStatus === "revoked") {
        throw new AurelithError("DOCUMENT_INVALID", "Entitlement is already revoked.", {
          reason: "already_revoked",
        });
      }
      const key: unknown = snap.get("key");
      const orgId: unknown = snap.get("orgId");
      const uid: unknown = snap.get("uid");

      const auditTail = await readAuditTail(
        tx,
        typeof orgId === "string" ? orgId : undefined,
      );

      tx.update(entitlementRef, {
        status: "revoked",
        revokedBy: caller.uid,
        revokedAt: now,
        revokeReason: data.reason,
        updatedAt: now,
      });

      writeAuditEvent(tx, {
        ...(typeof orgId === "string" ? { orgId } : {}),
        actor: { uid: caller.uid, type: "platform_admin" },
        action: "entitlement.revoked",
        targetPath: `${Collections.entitlements}/${data.entitlementId}`,
        targetId: data.entitlementId,
        before: { status: currentStatus ?? null },
        after: { status: "revoked" },
        correlationId,
        ...(ip === undefined ? {} : { ip }),
        metadata: {
          reason: data.reason,
          key: typeof key === "string" ? key : "unknown",
          scopeTarget: typeof orgId === "string" ? orgId : typeof uid === "string" ? uid : "unknown",
        },
      }, auditTail);

      return { status: "revoked" as const };
    });

    return { entitlementId: data.entitlementId, status: revoked.status };
  },
);
