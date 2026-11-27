/**
 * Weekly notification digest (Monday 07:00 UTC).
 *
 * For users whose preferences set `digest: true` on any category, unread
 * notifications since the last digest are aggregated into one email and (when
 * push is enabled and not quiet) one push. The digest marker is server-written
 * with a deterministic id per user+ISO week: the first run claims it, a second
 * run in the same week is a duplicate no-op. A persisted scan cursor ensures
 * large user sets continue across runs instead of starving later documents.
 */
import { onSchedule } from "firebase-functions/v2/scheduler";
import { Collections, getDb } from "../lib/firebase";
import { sha256Hex } from "../lib/audit";
import { readMillis, readString } from "../lib/values";
import { FUNCTIONS_REGION } from "../config";
import { createEmailProvider, type EmailProvider } from "./email";
import {
  NOTIFICATION_CATEGORIES,
  isWithinQuietHours,
  readNotificationPrefs,
  shouldDeliver,
  type NotificationPrefsMap,
 } from "./prefs";
 import { createPushProvider, readDevices, sendPushToUser, type PushProvider } from "./push";
import type { NotificationCategory } from "./templates";
import { createDigestUnsubscribeToken } from "./unsubscribe";

export const MAX_USERS_PER_RUN = 2_000;
export const MAX_UNREAD_PER_DIGEST = 200;
export const DIGEST_TOP_ITEMS = 5;

export function digestWeekKey(nowMs: number): string {
  const date = new Date(nowMs);
  const dayNumber = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - dayNumber);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((date.getTime() - yearStart.getTime()) / 86_400_000) + 1) / 7);
  return `${date.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

export function digestDocumentId(uid: string, weekKey: string): string {
  return `dgst_${sha256Hex(`${uid}\n${weekKey}`).slice(0, 28)}`;
}

export function digestEnabled(prefs: NotificationPrefsMap | undefined): boolean {
  if (prefs === undefined) return false;
  return Object.values(prefs).some((entry) => entry.digest === true);
}

export function digestPushAllowed(prefs: NotificationPrefsMap | undefined, nowMs: number): boolean {
  if (prefs === undefined) return false;
  const channels = prefs["default"] ?? prefs["agents"] ?? prefs["billing"] ?? prefs["product"] ?? {};
  if (channels.push !== true) return false;
  return !isWithinQuietHours(channels.quietHours, nowMs);
}

export interface DigestItem {
  readonly notificationId: string;
  readonly kind: string;
  readonly title: string;
  readonly createdAtMs: number;
}

export interface DigestSummary {
  readonly total: number;
  readonly counts: Readonly<Record<string, number>>;
  readonly top: readonly DigestItem[];
}

export function summariseNotifications(
  entries: ReadonlyArray<{
    notificationId: string;
    kind: string;
    title: string;
    createdAtMs: number;
  }>,
  topN = DIGEST_TOP_ITEMS,
): DigestSummary {
  const counts: Record<string, number> = {};
  for (const entry of entries) counts[entry.kind] = (counts[entry.kind] ?? 0) + 1;
  const top = [...entries]
    .sort((left, right) => right.createdAtMs - left.createdAtMs)
    .slice(0, topN);
  return { total: entries.length, counts, top };
}

export function digestEmailBody(summary: DigestSummary, unsubscribeUrl?: string): string {
  const counts = Object.entries(summary.counts)
    .map(([kind, count]) => `${kind}: ${count}`)
    .join(", ");
  const lines = summary.top.map((item) => `- ${item.title}`);
  return [
    `You have ${summary.total} unread notification${summary.total === 1 ? "" : "s"}.`,
    "",
    counts,
    "",
    ...lines,
    "",
    "Open AURELITH to review them.",
    ...(unsubscribeUrl === undefined ? [] : ["", `Unsubscribe from digest email: ${unsubscribeUrl}`]),
  ].join("\n");
}

export type DigestOutcome =
  | "sent"
  | "skipped_disabled"
  | "skipped_empty"
  | "skipped_duplicate"
  | "no_email"
  | "email_not_configured";

export interface DigestDeps {
  readonly emailProvider?: EmailProvider;
  readonly pushProvider?: PushProvider;
  readonly nowMs: number;
}

export async function runDigestForUser(uid: string, deps: DigestDeps): Promise<DigestOutcome> {
  const db = getDb();
  const userRef = db.collection(Collections.users).doc(uid);
  const user = await userRef.get();
  if (!user.exists) return "skipped_disabled";
  const prefs = readNotificationPrefs(user.get("notificationPrefs"));
  if (!digestEnabled(prefs)) return "skipped_disabled";

  const weekKey = digestWeekKey(deps.nowMs);
  const markerRef = db.collection(Collections.digestMarkers).doc(digestDocumentId(uid, weekKey));
  const lastDigestMs = readMillis(user.get("digestSentAt")) ?? 0;

  // A second run in the same ISO week is a duplicate even when nothing is unread.
  if ((await markerRef.get()).exists) return "skipped_duplicate";

  const unreadSnap = await db
    .collection(Collections.notifications)
    .where("uid", "==", uid)
    .where("readAt", "==", null)
    .where("channels.inApp", "==", true)
    .orderBy("createdAt", "desc")
    .limit(MAX_UNREAD_PER_DIGEST)
    .get();

  const entries = unreadSnap.docs
    .map((doc) => ({
      notificationId: doc.id,
      kind: readString(doc.get("kind")) ?? "unknown",
      category: readString(doc.get("category")) ?? "default",
      title: readString(doc.get("title")) ?? "(notification)",
      createdAtMs: readMillis(doc.get("createdAt")) ?? 0,
    }))
    .filter((entry) => entry.kind !== "digest" && entry.createdAtMs > lastDigestMs)
    .filter((entry) => NOTIFICATION_CATEGORIES.includes(entry.category as NotificationCategory))
    .filter((entry) => shouldDeliver({
      prefs,
      category: entry.category as NotificationCategory,
      channel: "email",
      nowMs: deps.nowMs,
    }).deliver);

  if (entries.length === 0) return "skipped_empty";

  const summary = summariseNotifications(entries);
  const email = deps.emailProvider ?? createEmailProvider();
  const emailAddress = readString(user.get("email"));

  // Claim the week first: idempotent even under two concurrent runs.
  try {
    await markerRef.create({
      markerId: markerRef.id,
      uid,
      orgId: null,
      category: "agents",
      data: { weekKey, total: summary.total },
      readAt: new Date(deps.nowMs),
      channels: { inApp: false, email: "pending", push: "pending" },
      createdAt: new Date(deps.nowMs),
      updatedAt: new Date(deps.nowMs),
    });
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? (error as { code?: unknown }).code
        : undefined;
    if (code === 6 || code === "already-exists") return "skipped_duplicate";
    throw error;
  }

  let outcome: DigestOutcome = "sent";
  if (emailAddress === undefined) {
    outcome = "no_email";
    await markerRef.update({ "channels.email": "no_address", updatedAt: new Date(deps.nowMs) });
  } else if (!email.configured) {
    outcome = "email_not_configured";
    await markerRef.update({ "channels.email": "not_configured", updatedAt: new Date(deps.nowMs) });
   } else {
    const appUrl = process.env["AURELITH_PUBLIC_APP_URL"] ?? process.env["NEXT_PUBLIC_APP_URL"];
    const token = createDigestUnsubscribeToken(uid, deps.nowMs);
    const unsubscribeUrl = appUrl !== undefined && token !== null
      ? new URL("/unsubscribe", appUrl).toString() + `?token=${encodeURIComponent(token)}`
      : undefined;
     const sent = await email.send({
       to: emailAddress,
       subject: `AURELITH digest — ${summary.total} update${summary.total === 1 ? "" : "s"}`,
      text: digestEmailBody(summary, unsubscribeUrl),
      ...(unsubscribeUrl === undefined ? {} : { listUnsubscribeUrl: unsubscribeUrl }),
      idempotencyKey: markerRef.id,
     });
    await markerRef.update({
      "channels.email": "sent",
      "channels.emailMessageId": sent.messageId,
      updatedAt: new Date(deps.nowMs),
    });
  }

  if (digestPushAllowed(prefs, deps.nowMs)) {
    const push = deps.pushProvider ?? createPushProvider();
    const pushOutcome = await sendPushToUser({
      devices: readDevices(user.get("devices")),
      prefs,
      category: "agents",
      title: "Your AURELITH digest",
      body: `${summary.total} update${summary.total === 1 ? "" : "s"} waiting`,
      data: { digestWeek: weekKey, total: String(summary.total) },
      nowMs: deps.nowMs,
      provider: push,
    });
    await markerRef.update({
      "channels.push": pushOutcome.delivered > 0 ? "sent" : (pushOutcome.reason ?? "skipped"),
      updatedAt: new Date(deps.nowMs),
    });
  } else {
    await markerRef.update({ "channels.push": "skipped", updatedAt: new Date(deps.nowMs) });
  }

  await userRef.update({ digestSentAt: new Date(deps.nowMs), updatedAt: new Date(deps.nowMs) });
  return outcome;
}

export interface DigestRunSummary {
  readonly inspected: number;
  readonly sent: number;
  readonly skipped: number;
  readonly failed: number;
}

export async function runDigests(deps: DigestDeps): Promise<DigestRunSummary> {
  const db = getDb();
  let inspected = 0;
  let sent = 0;
  let skipped = 0;
  let failed = 0;
  const cursorRef = db.collection(Collections.platformConfig).doc("digest_cursor");
  const cursorSnap = await cursorRef.get();
  let cursor = readString(cursorSnap.get("cursor")) ?? undefined;

  while (inspected < MAX_USERS_PER_RUN) {
    let query = db.collection(Collections.users).orderBy("__name__").limit(Math.min(300, MAX_USERS_PER_RUN - inspected));
    if (cursor !== undefined) query = query.startAfter(cursor);
    const page = await query.get();
    if (page.empty) {
      cursor = undefined;
      break;
    }
    for (const user of page.docs) {
      inspected += 1;
      try {
        const outcome = await runDigestForUser(user.id, deps);
        if (outcome === "sent") sent += 1;
        else if (outcome === "skipped_duplicate") skipped += 1;
        else if (outcome === "skipped_disabled" || outcome === "skipped_empty") skipped += 1;
        else failed += 1;
      } catch {
        failed += 1;
      }
    }
    cursor = page.size < 300 ? undefined : page.docs.at(-1)?.id;
  }
  await cursorRef.set({ cursor: cursor ?? null, updatedAt: new Date(deps.nowMs) }, { merge: true });
  return { inspected, sent, skipped, failed };
}

export const sendDigestWeekly = onSchedule(
  {
    schedule: "0 7 * * 1",
    timeZone: "UTC",
    region: FUNCTIONS_REGION,
    timeoutSeconds: 540,
    memory: "256MiB",
    retryCount: 0,
  },
  async () => {
    const summary = await runDigests({ nowMs: Date.now() });
    console.log(JSON.stringify({ severity: "INFO", message: "send_digest_weekly", ...summary }));
  },
);

