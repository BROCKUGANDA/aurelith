"use client";

import { limit, orderBy, query, where } from "firebase/firestore";
import {
  collection as firestoreCollection,
  doc,
  getDocs,
  updateDoc,
  writeBatch,
} from "firebase/firestore";
import { z } from "zod";
import { AurelithError } from "@/lib/domain/errors";
import { callFunction } from "@/lib/firebase/functions";
import { getFirestoreDb } from "@/lib/firebase/firestore";
import { mapFirestoreError, parseDoc, toIso } from "../firestore-map";
import { notificationSchema, type CloudNotification } from "../schemas";
import type { OrgContext } from "../org-context";

export type CloudNotificationRecord = CloudNotification & { id: string };

/**
 * Notifications are per-user (`uid`), not per-org: firestore.rules allows a read
 * only when `resource.data.uid == request.auth.uid`. The org is carried on the
 * document for context and filtered in the UI, never used as the query scope.
 */
export async function listNotifications(
  context: OrgContext,
  uid: string,
): Promise<readonly CloudNotificationRecord[]> {
  if (uid.length === 0 || uid !== context.actorUid) {
    throw mapFirestoreError(new Error("permission-denied"), "notifications.list");
  }

  try {
    const snapshot = await getDocs(
      query(
        firestoreCollection(getFirestoreDb(), "notifications"),
         where("uid", "==", uid),
        where("channels.inApp", "==", true),
         orderBy("createdAt", "desc"),
        limit(30),
      ),
    );
    return snapshot.docs
      .map((entry) =>
        parseDoc(notificationSchema, {
          id: entry.id,
          data: entry.data(),
          schemaName: "notifications",
        }),
      )
      .filter((item) => item.orgId === null || item.orgId === context.orgId)
      .map((item) => ({ ...item, createdAt: toIso(item.createdAt) }));
  } catch (error) {
    throw mapFirestoreError(error, "notifications.list");
  }
}

/* -------------------------------------------------------------------------- */
/* Writes allowed by firestore.rules: only `readAt`, only your own document.   */
/* -------------------------------------------------------------------------- */

export async function markNotificationRead(notificationId: string): Promise<void> {
  // No clientMutationId here: the rule allowlist is exactly ['readAt'].
  await updateDoc(doc(getFirestoreDb(), "notifications", notificationId), {
    readAt: new Date(),
  }).catch((error: unknown) => {
    throw mapFirestoreError(error, "notifications.markRead");
  });
}

export async function markAllNotificationsRead(notificationIds: readonly string[]): Promise<number> {
  const db = getFirestoreDb();
  const batch = writeBatch(db);
  const now = new Date();
  for (const id of notificationIds.slice(0, 30)) {
    batch.update(doc(db, "notifications", id), { readAt: now });
  }
  try {
    await batch.commit();
    return Math.min(notificationIds.length, 30);
  } catch (error) {
    throw mapFirestoreError(error, "notifications.markAllRead");
  }
}

export const NOTIFICATION_PREF_CATEGORIES = ["billing", "agents", "security", "product", "default"] as const;
export type NotificationPrefCategory = (typeof NOTIFICATION_PREF_CATEGORIES)[number];

export interface ChannelPrefsInput {
  readonly inApp?: boolean;
  readonly email?: boolean;
  readonly push?: boolean;
  readonly digest?: boolean;
  readonly quietHours?: { readonly start: string; readonly end: string };
}

export type NotificationPrefsInput = Partial<Record<NotificationPrefCategory, ChannelPrefsInput>>;

const channelPrefsInputSchema = z
  .object({
    inApp: z.boolean().optional(),
    email: z.boolean().optional(),
    push: z.boolean().optional(),
    digest: z.boolean().optional(),
    quietHours: z
      .object({
        start: z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/),
        end: z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/),
      })
      .strict()
      .optional(),
  })
  .strict();

const prefsResponseSchema = z.object({
  uid: z.string().min(1),
  securityForced: z.boolean().optional(),
  notificationPrefs: z
    .record(
      z.string(),
      z.object({
        inApp: z.boolean().optional(),
        email: z.boolean().optional(),
        push: z.boolean().optional(),
        digest: z.boolean().optional(),
        quietHours: z.object({ startHour: z.number().int(), endHour: z.number().int() }).optional(),
      }),
    )
    .optional(),
});
export type NotificationPrefsResponse = z.infer<typeof prefsResponseSchema>;

/**
 * `setUserPreferences` deep-merges per category and forces `security.inApp=true`.
 * The response reports `securityForced` so the UI can explain the override
 * instead of silently pretending the switch stuck.
 */
export async function saveNotificationPrefs(
  input: NotificationPrefsInput,
): Promise<NotificationPrefsResponse> {
  const parsed = z.record(z.string(), channelPrefsInputSchema).safeParse(input);
  if (!parsed.success) {
    throw new AurelithError("DOCUMENT_INVALID", {
      context: {
        reason: "invalid_notification_prefs",
        fields: parsed.error.issues.map((issue) => issue.path.join(".")).slice(0, 6).join(","),
      },
    });
  }

  const raw = await callFunction<{ notificationPrefs: NotificationPrefsInput }, unknown>(
    "setUserPreferences",
    { notificationPrefs: input },
  );
  const response = prefsResponseSchema.safeParse(raw);
  if (!response.success) {
    throw new AurelithError("INTERNAL_ERROR", {
      context: { reason: "callable_shape_mismatch", operation: "setUserPreferences" },
    });
  }
  return response.data;
}
