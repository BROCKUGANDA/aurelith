/**
 * Notification creation.
 *
 * One entry point for every producer (billing, agents, security). It:
 *   1. renders the typed template;
 *   2. consults `users.notificationPrefs` for the category (in-app always for
 *      security; quiet hours never silence in-app);
 *   3. writes an idempotent `notifications/{id}` document (deterministic id);
 *   4. sends email only when the pref allows it and a transport exists.
 *
 * Delivery problems never fail the caller's transaction: the in-app record is the
 * contract, email is best-effort and its outcome is stored on the document.
 */

import { Collections, getDb } from "../lib/firebase";
import { sha256Hex } from "../lib/audit";
import { ConfigurationError, isAurelithError, redactForLog } from "../lib/errors";
import { readString } from "../lib/values";
import { createEmailProvider, type EmailProvider } from "./email";
import { createPushProvider, readDevices, removeTokens, sendPushToUser, shouldSendPush, type PushProvider } from "./push";
 import { readNotificationPrefs, shouldDeliver, type NotificationPrefsMap } from "./prefs";
import { renderTemplate, type NotificationData, type NotificationKind } from "./templates";

export interface CreateNotificationParams {
  readonly uid: string;
  readonly orgId?: string;
  readonly kind: NotificationKind;
  readonly data: NotificationData;
  readonly idempotencyKey: string;
  readonly nowMs: number;
  readonly correlationId: string;
  /** Injecting a transport is how tests avoid SMTP. */
  readonly emailProvider?: EmailProvider;
  readonly pushProvider?: PushProvider;
  readonly prefsOverride?: NotificationPrefsMap;
}

export type EmailOutcome = "sent" | "skipped" | "failed" | "duplicate";

export interface NotificationOutcome {
  readonly notificationId: string;
  readonly duplicated: boolean;
  readonly inApp: boolean;
  readonly email: EmailOutcome;
  readonly push?: string;
  readonly reason?: string;
}

export function notificationDocumentId(
  uid: string,
  kind: NotificationKind,
  idempotencyKey: string,
): string {
  return `ntf_${sha256Hex(`${uid}\n${kind}\n${idempotencyKey}`).slice(0, 28)}`;
}

function isAlreadyExists(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;
  const code: unknown = error.code;
  return code === 6 || code === "already-exists";
}

async function readUserContext(uid: string): Promise<{
  email: string | undefined;
  prefs: NotificationPrefsMap | undefined;
  devices: unknown;
}> {
  const snap = await getDb().collection(Collections.users).doc(uid).get();
  if (!snap.exists) return { email: undefined, prefs: undefined, devices: undefined };
  return {
    email: readString(snap.get("email")),
    prefs: readNotificationPrefs(snap.get("notificationPrefs")),
    devices: snap.get("devices"),
  };
}

export async function createNotification(
  params: CreateNotificationParams,
): Promise<NotificationOutcome> {
  const template = renderTemplate(params.kind, params.data);
  const notificationId = notificationDocumentId(params.uid, params.kind, params.idempotencyKey);
  const context = await readUserContext(params.uid);
  const prefs = params.prefsOverride ?? context.prefs;

  const inAppDecision = shouldDeliver({
    prefs,
    category: template.category,
    channel: "inApp",
    nowMs: params.nowMs,
  });
   const emailDecision = shouldDeliver({
     prefs,
     category: template.category,
     channel: "email",
     nowMs: params.nowMs,
   });
  const devices = readDevices(context.devices);
  const pushDecision = shouldSendPush({
    prefs,
    category: template.category,
    nowMs: params.nowMs,
    hasToken: devices.length > 0,
  });
  if (!inAppDecision.deliver && !emailDecision.deliver && !pushDecision.deliver) {
    return {
      notificationId,
      duplicated: false,
      inApp: false,
      email: "skipped",
      push: "skipped",
      reason: "all_channels_disabled",
    };
  }
 
   const db = getDb();
  const ref = db.collection(Collections.notifications).doc(notificationId);
  const now = new Date(params.nowMs);

  let duplicated = false;
  try {
    await ref.create({
      notificationId,
      uid: params.uid,
      orgId: params.orgId ?? null,
      kind: params.kind,
      category: template.category,
      title: template.subject,
      body: template.text,
      data: params.data,
      readAt: null,
      idempotencyKeyHash: sha256Hex(`${params.uid}\n${params.kind}\n${params.idempotencyKey}`).slice(0, 32),
      channels: {
        inApp: inAppDecision.deliver,
        email: emailDecision.deliver ? "pending" : emailDecision.reason,
      },
      createdAt: now,
      updatedAt: now,
    });
  } catch (error) {
    if (!isAlreadyExists(error)) throw error;
    duplicated = true;
  }

  if (duplicated) {
    return {
      notificationId,
      duplicated: true,
      inApp: inAppDecision.deliver,
      email: "duplicate",
      push: "duplicate",
      ...(inAppDecision.deliver ? {} : { reason: inAppDecision.reason }),
    };
  }

  // Push is part of the fan-out, not a digest-only path. Security bypasses quiet
  // hours inside shouldSendPush; token pruning is applied to the user document.
  let pushStatus: string;
  try {
    const pushProvider = params.pushProvider ?? createPushProvider();
    const pushOutcome = await sendPushToUser({
      devices,
      prefs,
      category: template.category,
      title: template.subject,
      body: template.text,
      data: { kind: params.kind, notificationId },
      nowMs: params.nowMs,
      provider: pushProvider,
    });
    pushStatus = pushOutcome.delivered > 0 ? "sent" : (pushOutcome.reason ?? "skipped");
    if (pushOutcome.prunedTokens.length > 0) {
      const pruned = new Set(pushOutcome.prunedTokens);
      await getDb()
        .collection(Collections.users)
        .doc(params.uid)
        .update({ devices: removeTokens(devices, pruned), updatedAt: new Date(params.nowMs) })
        .catch(() => undefined);
    }
  } catch {
    pushStatus = "failed";
  }
  await ref.update({ "channels.push": pushStatus, updatedAt: new Date(params.nowMs) });

  if (!emailDecision.deliver) {
    return {
      notificationId,
      duplicated: false,
      inApp: inAppDecision.deliver,
      email: "skipped",
      push: pushStatus,
      reason: emailDecision.reason,
    };
  }

  if (context.email === undefined) {
    await ref.update({ "channels.email": "no_address", updatedAt: new Date(params.nowMs) });
    return {
      notificationId,
      duplicated: false,
      inApp: inAppDecision.deliver,
      email: "skipped",
      push: pushStatus,
      reason: "no_email_address",
    };
  }

  const provider = params.emailProvider ?? createEmailProvider();
  if (!provider.configured) {
    try {
      await provider.send({
        to: context.email,
        subject: template.subject,
        text: template.text,
        html: template.html,
        idempotencyKey: notificationId,
      });
    } catch (error) {
      // Disabled transport: record the reason, never crash the producer.
      await ref.update({
        "channels.email": "not_configured",
        "channels.emailReason":
          error instanceof ConfigurationError ? error.variable : "not_configured",
        updatedAt: new Date(params.nowMs),
      });
    }
    return {
      notificationId,
      duplicated: false,
      inApp: inAppDecision.deliver,
      email: "skipped",
      push: pushStatus,
      reason: "email_not_configured",
    };
  }

  try {
    const sent = await provider.send({
      to: context.email,
      subject: template.subject,
      text: template.text,
      html: template.html,
      idempotencyKey: notificationId,
    });
    await ref.update({
      "channels.email": "sent",
      "channels.emailMessageId": sent.messageId,
      updatedAt: new Date(params.nowMs),
    });
    return {
      notificationId,
      duplicated: false,
      inApp: inAppDecision.deliver,
      email: "sent",
      push: pushStatus,
    };
  } catch (error) {
    const reason = isAurelithError(error) ? error.code : "email_failed";
    console.warn(
      JSON.stringify({
        severity: "WARNING",
        message: "notification_email_failed",
        correlationId: params.correlationId,
        notificationId,
        reason,
        detail: error instanceof Error ? redactForLog(error.message) : typeof error,
      }),
    );
    await ref.update({
      "channels.email": "failed",
      "channels.emailReason": reason,
      updatedAt: new Date(params.nowMs),
    });
    return {
      notificationId,
      duplicated: false,
      inApp: inAppDecision.deliver,
      email: "failed",
      push: pushStatus,
      reason,
    };
  }
}

/**
 * Notifies the people who can act on an org-level event: the owner plus every
 * active `org.admin` member. Each recipient gets their own idempotent document.
 */
export async function notifyOrgAdmins(params: {
  readonly orgId: string;
  readonly kind: NotificationKind;
  readonly data: NotificationData;
  readonly idempotencyKey: string;
  readonly nowMs: number;
  readonly correlationId: string;
  readonly emailProvider?: EmailProvider;
}): Promise<readonly NotificationOutcome[]> {
  const db = getDb();
  const [orgSnap, adminsSnap] = await Promise.all([
    db.collection(Collections.organizations).doc(params.orgId).get(),
    db
      .collection(Collections.memberships(params.orgId))
      .where("roleIds", "array-contains", "org.admin")
      .where("status", "==", "active")
      .limit(10)
      .get(),
  ]);

  const recipients = new Set<string>();
  const ownerUid = orgSnap.exists ? readString(orgSnap.get("ownerUid")) : undefined;
  if (ownerUid !== undefined) recipients.add(ownerUid);
  for (const doc of adminsSnap.docs) {
    const uid = readString(doc.get("uid")) ?? doc.id;
    recipients.add(uid);
  }

  const outcomes: NotificationOutcome[] = [];
  for (const uid of recipients) {
    outcomes.push(
      await createNotification({
        uid,
        orgId: params.orgId,
        kind: params.kind,
        data: params.data,
        idempotencyKey: `${params.idempotencyKey}:${uid}`,
        nowMs: params.nowMs,
        correlationId: params.correlationId,
        ...(params.emailProvider === undefined ? {} : { emailProvider: params.emailProvider }),
      }),
    );
  }
  return outcomes;
}

/** Notifies one user (run owner, security alert recipient). */
export async function notifyUser(params: {
  readonly uid: string;
  readonly orgId?: string;
  readonly kind: NotificationKind;
  readonly data: NotificationData;
  readonly idempotencyKey: string;
  readonly nowMs: number;
  readonly correlationId: string;
  readonly emailProvider?: EmailProvider;
}): Promise<NotificationOutcome> {
  return createNotification({
    uid: params.uid,
    ...(params.orgId === undefined ? {} : { orgId: params.orgId }),
    kind: params.kind,
    data: params.data,
    idempotencyKey: params.idempotencyKey,
    nowMs: params.nowMs,
    correlationId: params.correlationId,
    ...(params.emailProvider === undefined ? {} : { emailProvider: params.emailProvider }),
  });
}

/** Platform-level operational alerts (sweep saturation, abuse flags). */
export async function notifyPlatformAdmins(params: {
  readonly kind: NotificationKind;
  readonly data: NotificationData;
  readonly idempotencyKey: string;
  readonly nowMs: number;
  readonly correlationId: string;
}): Promise<number> {
  const admins = await getDb().collection(Collections.platformAdmins).limit(20).get();
  let notified = 0;
  for (const admin of admins.docs) {
    await notifyUser({
      uid: admin.id,
      kind: params.kind,
      data: params.data,
      idempotencyKey: `${params.idempotencyKey}:${admin.id}`,
      nowMs: params.nowMs,
      correlationId: params.correlationId,
    })
      .then(() => { notified += 1; })
      .catch(() => undefined);
  }
  return notified;
}
