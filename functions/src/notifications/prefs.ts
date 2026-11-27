/**
 * Notification preference gating (pure).
 *
 * Source of truth: `users/{uid}.notificationPrefs`, keyed by category, each entry
 * `{ inApp, email, push, digest, quietHours: { startHour, endHour } }` (§3.1).
 * `default` may supply fallbacks. Documented default when no preference exists:
 * **in-app ON, email OFF, push OFF**. In-app is the contract (it is the in-product
 * inbox); external delivery requires an explicit opt-in, so an unconfigured user
 * is never emailed by surprise.
 *
 * Rules:
 *   - `security` is never suppressed in-app. A security alert the user could
 *     silence is not an alert.
 *   - quiet hours suppress email/push, never in-app.
 *   - `push` has no transport in this deployment; the decision is still computed
 *     so the stored preference is meaningful.
 */

import { z } from "zod";
import type { NotificationCategory } from "./templates";

export const NOTIFICATION_CATEGORIES: readonly NotificationCategory[] = [
  "billing",
  "agents",
  "security",
  "product",
];

export interface QuietHours {
  /** 0–23, UTC. startHour <= endHour means a same-day window. */
  readonly startHour: number;
  readonly endHour: number;
}

/** Stored/contract form: `{start: "HH:mm", end: "HH:mm"}` (24h, UTC). */
export const QUIET_HOURS_PATTERN = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

export const quietHoursInputSchema = z
  .object({
    start: z.string().regex(QUIET_HOURS_PATTERN, "must be HH:mm"),
    end: z.string().regex(QUIET_HOURS_PATTERN, "must be HH:mm"),
  })
  .strict();

export const channelPrefsInputSchema = z
  .object({
    inApp: z.boolean().optional(),
    email: z.boolean().optional(),
    push: z.boolean().optional(),
    digest: z.boolean().optional(),
    quietHours: quietHoursInputSchema.optional(),
  })
  .strict();

/** Only these category keys may appear. Unknown keys are rejected (strict). */
export const NOTIFICATION_PREF_CATEGORIES = [
  "billing",
  "agents",
  "security",
  "product",
  "default",
] as const;

export const notificationPrefsInputSchema = z
  .object({
    billing: channelPrefsInputSchema.optional(),
    agents: channelPrefsInputSchema.optional(),
    security: channelPrefsInputSchema.optional(),
    product: channelPrefsInputSchema.optional(),
    default: channelPrefsInputSchema.optional(),
  })
  .strict();

export type NotificationPrefsInput = z.infer<typeof notificationPrefsInputSchema>;

function hourOf(time: string): number {
  return Number(time.slice(0, 2));
}

/**
 * Normalises client input into the internal shape and enforces the one rule the
 * client may not override: **security in-app alerts are always on**. The result
 * reports whether that override happened so the UI can explain it.
 */
export function normaliseIncomingPrefs(input: NotificationPrefsInput): {
  readonly prefs: NotificationPrefsMap;
  readonly securityForced: boolean;
} {
  const prefs: Record<string, ChannelPrefs> = {};
  let securityForced = false;
  for (const [category, value] of Object.entries(input)) {
    if (value === undefined) continue;
    const entry: Record<string, unknown> = {};
    for (const channel of ["inApp", "email", "push", "digest"] as const) {
      if (value[channel] !== undefined) entry[channel] = value[channel];
    }
    if (value.quietHours !== undefined) {
      entry["quietHours"] = {
        startHour: hourOf(value.quietHours.start),
        endHour: hourOf(value.quietHours.end),
      };
    }
    if (category === "security" && entry["inApp"] === false) {
      entry["inApp"] = true;
      securityForced = true;
    }
    prefs[category] = entry as ChannelPrefs;
  }
  return { prefs, securityForced };
}

export interface ChannelPrefs {
  readonly inApp?: boolean;
  readonly email?: boolean;
  readonly push?: boolean;
  readonly digest?: boolean;
  readonly quietHours?: QuietHours;
}

export type NotificationPrefsMap = Readonly<Record<string, ChannelPrefs>>;

export type NotificationChannel = "inApp" | "email" | "push";

export interface DeliveryDecision {
  readonly deliver: boolean;
  readonly reason: string;
}

export function isWithinQuietHours(window: QuietHours | undefined, nowMs: number): boolean {
  if (window === undefined) return false;
  const start = Math.max(0, Math.min(23, Math.floor(window.startHour)));
  const end = Math.max(0, Math.min(23, Math.floor(window.endHour)));
  const hour = new Date(nowMs).getUTCHours();
  return start <= end ? hour >= start && hour < end : hour >= start || hour < end;
}

function prefsFor(
  prefs: NotificationPrefsMap | undefined,
  category: NotificationCategory,
): ChannelPrefs {
  if (prefs === undefined) return {};
  const specific = prefs[category];
  const fallback = prefs["default"] ?? {};
  if (specific === undefined) return fallback;
  return { ...fallback, ...specific };
}

/**
 * Documented default resolved by `shouldDeliver` when no preference exists:
 * inApp=true, email=false, push=false. Kept as a constant so the comment and the
 * behaviour are asserted together.
 */
export const DEFAULT_CHANNELS = { inApp: true, email: false, push: false } as const;

export function shouldDeliver(params: {
  readonly prefs: NotificationPrefsMap | undefined;
  readonly category: NotificationCategory;
  readonly channel: NotificationChannel;
  readonly nowMs: number;
}): DeliveryDecision {
  const channelPrefs = prefsFor(params.prefs, params.category);

  if (params.category === "security" && params.channel === "inApp") {
    return { deliver: true, reason: "security_always_in_app" };
  }

  const enabled =
    params.channel === "inApp"
      ? channelPrefs.inApp !== false
      : params.channel === "email"
        ? channelPrefs.email === true
        : channelPrefs.push === true;
  if (!enabled) {
    return {
      deliver: false,
      reason: params.channel === "inApp" ? "in_app_disabled" : `${params.channel}_disabled`,
    };
  }

  if (params.channel !== "inApp" && isWithinQuietHours(channelPrefs.quietHours, params.nowMs)) {
    return { deliver: false, reason: "quiet_hours" };
  }

  return { deliver: true, reason: "enabled" };
}

/** Reads `notificationPrefs` out of a user document without trusting its shape. */
export function readNotificationPrefs(value: unknown): NotificationPrefsMap | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const map: Record<string, ChannelPrefs> = {};
  for (const [category, raw] of Object.entries(value)) {
    if (typeof raw !== "object" || raw === null) continue;
    const record = raw as Record<string, unknown>;
    const quiet = record["quietHours"];
    map[category] = {
      ...(typeof record["inApp"] === "boolean" ? { inApp: record["inApp"] } : {}),
      ...(typeof record["email"] === "boolean" ? { email: record["email"] } : {}),
      ...(typeof record["push"] === "boolean" ? { push: record["push"] } : {}),
      ...(typeof record["digest"] === "boolean" ? { digest: record["digest"] } : {}),
      ...(typeof quiet === "object" && quiet !== null
        ? (() => {
            const recordQuiet = quiet as Record<string, unknown>;
            const legacyStart = recordQuiet["startHour"];
            const legacyEnd = recordQuiet["endHour"];
            if (typeof legacyStart === "number" && typeof legacyEnd === "number") {
              return { quietHours: { startHour: legacyStart, endHour: legacyEnd } };
            }
            // Contract form: {start: "HH:mm", end: "HH:mm"}.
            const start = recordQuiet["start"];
            const end = recordQuiet["end"];
            if (
              typeof start === "string" &&
              typeof end === "string" &&
              QUIET_HOURS_PATTERN.test(start) &&
              QUIET_HOURS_PATTERN.test(end)
            ) {
              return { quietHours: { startHour: hourOf(start), endHour: hourOf(end) } };
            }
            return {};
          })()
        : {}),
    };
  }
  return map;
}
