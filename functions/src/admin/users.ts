/**
 * User administration (platform admin only).
 *
 * `setUserStatus` is the authoritative block: `resolveCaller` refuses any
 * non-active profile status. Refresh-token revocation is best-effort on top (it
 * kills existing sessions immediately when the Auth API is reachable).
 */

import { z } from "zod";
import { Collections, getAdminAuth, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { AurelithError, redactForLog } from "../lib/errors";
import { documentIdSchema } from "../lib/validation";
import { readMillis, readString } from "../lib/values";
import { auditAdminAction, prefixUpperBound } from "./audit";

export const USER_STATUSES = ["active", "suspended", "pendingDeletion"] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

const listUsersSchema = z
  .object({
    query: z.string().trim().max(254).optional(),
    status: z.enum(USER_STATUSES).optional(),
    cursor: documentIdSchema().optional(),
    limit: z.number().int().min(1).max(50).default(25),
  })
  .strict();

const setStatusSchema = z
  .object({
    uid: documentIdSchema(),
    status: z.enum(USER_STATUSES),
    reason: z.string().trim().min(3).max(500),
  })
  .strict();

interface UserRow {
  readonly uid: string;
  readonly email: string | null;
  readonly status: string;
  readonly mfaEnrolled: boolean;
  readonly createdAtMs: number | null;
}

async function readUserRow(uid: string, data: Record<string, unknown>): Promise<UserRow> {
  const mfa = data["mfa"];
  const enrolled =
    typeof mfa === "object" && mfa !== null && (mfa as Record<string, unknown>)["enrolled"] === true;
  return {
    uid,
    email: readString(data["email"]) ?? null,
    status: readString(data["status"]) ?? "unknown",
    mfaEnrolled: enrolled,
    createdAtMs: readMillis(data["createdAt"]) ?? null,
  };
}

export const listUsers = defineCallable(
  { platformAdminOnly: true, timeoutSeconds: 30 },
  listUsersSchema,
  async ({ data }) => {
    const db = getDb();
    const collection = db.collection(Collections.users);

    if (data.query !== undefined && data.query !== "") {
      const query = data.query.trim().toLowerCase();
      const byUid = await collection.doc(query).get();
      const byEmail = await collection.where("email", "==", query).limit(data.limit).get();
      const rows: UserRow[] = [];
      if (byUid.exists) rows.push(await readUserRow(byUid.id, byUid.data() ?? {}));
      for (const doc of byEmail.docs) {
        if (rows.some((row) => row.uid === doc.id)) continue;
        rows.push(await readUserRow(doc.id, doc.data()));
      }
      // Prefix search on email for partial lookups (bounded).
      if (rows.length < data.limit) {
        const prefix = await collection
          .where("email", ">=", query)
          .where("email", "<=", prefixUpperBound(query))
          .limit(data.limit - rows.length)
          .get();
        for (const doc of prefix.docs) {
          if (rows.some((row) => row.uid === doc.id)) continue;
          rows.push(await readUserRow(doc.id, doc.data()));
        }
      }
      return { users: rows.slice(0, data.limit), nextCursor: null };
    }

    let query = collection.orderBy("__name__").limit(data.limit + 1);
    if (data.status !== undefined) {
      query = collection
        .where("status", "==", data.status)
        .orderBy("__name__")
        .limit(data.limit + 1);
    }
    if (data.cursor !== undefined) query = query.startAfter(data.cursor);
    const snap = await query.get();
    const docs = snap.docs.slice(0, data.limit);
    const users: UserRow[] = [];
    for (const doc of docs) users.push(await readUserRow(doc.id, doc.data()));
    return {
      users,
      nextCursor: snap.docs.length > data.limit ? (docs.at(-1)?.id ?? null) : null,
    };
  },
);

export const setUserStatus = defineCallable(
  { platformAdminOnly: true, consumeAppCheckToken: true, timeoutSeconds: 30 },
  setStatusSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const db = getDb();
    const userRef = db.collection(Collections.users).doc(data.uid);
    const snap = await userRef.get();
    if (!snap.exists) {
      throw new AurelithError("DOCUMENT_INVALID", "User not found.", { reason: "user_missing" });
    }
    const previousStatus = readString(snap.get("status")) ?? "unknown";
    const now = new Date(nowMs);

    await userRef.set(
      {
        status: data.status,
        statusReason: data.reason,
        statusUpdatedAt: now,
        statusUpdatedBy: caller.uid,
        ...(data.status === "pendingDeletion" ? { deletionRequestedAt: now } : {}),
        ...(data.status === "active" ? { deletionRequestedAt: null } : {}),
        updatedAt: now,
      },
      { merge: true },
    );

    // Best-effort: the profile status is the gate; this kills live sessions.
    let tokensRevoked = false;
    if (data.status !== "active") {
      try {
        await getAdminAuth().revokeRefreshTokens(data.uid);
        tokensRevoked = true;
      } catch (error) {
        console.warn(
          JSON.stringify({
            severity: "WARNING",
            message: "revoke_refresh_tokens_failed",
            correlationId,
            uid: data.uid,
            detail: error instanceof Error ? redactForLog(error.message) : typeof error,
          }),
        );
      }
    }

    await auditAdminAction({
      actorUid: caller.uid,
      action: "platform.user.status_changed",
      targetPath: `${Collections.users}/${data.uid}`,
      targetId: data.uid,
      before: { status: previousStatus },
      after: { status: data.status, tokensRevoked },
      correlationId,
      reason: data.reason,
      ...(ip === undefined ? {} : { ip }),
    });

    return { uid: data.uid, status: data.status, tokensRevoked };
  },
);
