import { consumeRateLimit } from "../guards/rate-limit";
/**
 * Identity callables.
 *
 * The client may set presentation preferences. It may not set anything that
 * gates trust: `platformAdmin`, `plan`, `entitlements`, usage counters, or
 * `status`. Those keys are stripped by the schema (zod strict) and additionally
 * locked in firestore.rules.
 */

import { z } from "zod";
import { Collections, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { appendAuditEvent } from "../lib/audit";
import { AurelithError } from "../lib/errors";
import {
  notificationPrefsInputSchema,
  normaliseIncomingPrefs,
  type NotificationPrefsMap,
} from "../notifications/prefs";

const localeSchema = z
  .string()
  .trim()
  .regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/, "must be a BCP-47 language tag");

const timeZoneSchema = z.string().trim().min(1).max(64);

const preferencesSchema = z
  .object({
    locale: localeSchema.optional(),
    timeZone: timeZoneSchema.optional(),
    theme: z.enum(["light", "dark", "system"]).optional(),
    reducedMotion: z.boolean().optional(),
    defaultModelProfileId: z.string().trim().min(1).max(128).optional(),
    notifications: z
      .object({
        email: z.boolean().optional(),
        push: z.boolean().optional(),
        productUpdates: z.boolean().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

const bootstrapSchema = z
  .object({
    displayName: z.string().trim().min(1).max(120).optional(),
    locale: localeSchema.optional(),
    timeZone: timeZoneSchema.optional(),
  })
  .strict();

const setPreferencesSchema = z
  .object({
    preferences: preferencesSchema.optional(),
    /** Contract field written by the app's settings page (§3.1). */
    notificationPrefs: notificationPrefsInputSchema.optional(),
  })
  .strict()
  .refine((value) => value.preferences !== undefined || value.notificationPrefs !== undefined, {
    message: "at least one of preferences or notificationPrefs is required",
  });

/** Fields the server owns on users/{uid}; never accepted from input. */
export const USER_LOCKED_FIELDS = [
  "platformAdmin",
  "entitlements",
  "plan",
  "status",
  "usageCounters",
  "orgIds",
] as const;

export const bootstrapUserProfile = defineCallable(
  { timeoutSeconds: 30 },
  bootstrapSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const db = getDb();
    const userRef = db.collection(Collections.users).doc(caller.uid);

    const existing = await userRef.get();
    if (existing.exists) {
      // Idempotent: only refresh values the user explicitly supplied.
      const patch: Record<string, unknown> = { updatedAt: new Date(nowMs) };
      if (data.displayName !== undefined) patch["displayName"] = data.displayName;
      if (data.locale !== undefined) patch["locale"] = data.locale;
      if (data.timeZone !== undefined) patch["timeZone"] = data.timeZone;
      await userRef.update(patch);
      return { created: false, uid: caller.uid };
    }

    const profile = {
      uid: caller.uid,
      email: caller.email ?? null,
      emailVerified: caller.emailVerified,
      displayName: data.displayName ?? caller.email?.split("@")[0] ?? null,
      locale: data.locale ?? "en",
      timeZone: data.timeZone ?? "UTC",
      theme: "system",
      status: "active",
      plan: "free",
      platformAdmin: false,
      entitlements: [],
      usageCounters: {},
      orgIds: [],
      schemaVersion: 1,
      createdAt: new Date(nowMs),
      updatedAt: new Date(nowMs),
    };

    await userRef.create(profile);
    await appendAuditEvent({
      actor: { uid: caller.uid, type: "user" },
      action: "user.profile.bootstrapped",
      targetPath: `${Collections.users}/${caller.uid}`,
      targetId: caller.uid,
      after: { uid: caller.uid, plan: profile.plan, status: profile.status },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });

    return { created: true, uid: caller.uid };
  },
);

export const setUserPreferences = defineCallable(
  { timeoutSeconds: 20 },
  setPreferencesSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    await consumeRateLimit({
      tier: "callable.write",
      uid: caller.uid,
      orgId:
        typeof (data as { orgId?: unknown }).orgId === "string"
          ? (data as { orgId: string }).orgId
          : undefined,
      nowMs: Date.now(),
    });
    const db = getDb();
    const userRef = db.collection(Collections.users).doc(caller.uid);

    // Explicit allowlist: only these paths can be written by the owner.
    const updates: Record<string, unknown> = { updatedAt: new Date(nowMs) };
    for (const key of ["locale", "timeZone", "theme", "reducedMotion", "defaultModelProfileId"] as const) {
      const value = data.preferences?.[key];
      if (value !== undefined) updates[key] = value;
    }
    if (data.preferences?.notifications !== undefined) {
      updates["notifications"] = data.preferences.notifications;
    }

    const incoming =
      data.notificationPrefs === undefined
        ? undefined
        : normaliseIncomingPrefs(data.notificationPrefs);

    const before = await db.runTransaction(async (tx) => {
      const snap = await tx.get(userRef);
      if (!snap.exists) {
        // Preferences require a profile; never invent one silently.
        return null;
      }
      // Deep merge per category: an update touching `billing` must not erase
      // `agents` or `security`.
      if (incoming !== undefined) {
        const currentPrefs = readStoredPrefs(snap.get("notificationPrefs"));
        updates["notificationPrefs"] = mergePrefs(currentPrefs, incoming.prefs);
      }
      tx.update(userRef, updates);
      const current = snap.data() ?? {};
      return {
        locale: current["locale"] ?? null,
        timeZone: current["timeZone"] ?? null,
        theme: current["theme"] ?? null,
      };
    });

    if (before === null) {
      throw new AurelithError(
        "AUTH_DENIED",
        "User profile is not initialized. Complete sign-in first.",
        { reason: "profile_missing" },
      );
    }

    await appendAuditEvent({
      actor: { uid: caller.uid, type: "user" },
      action: "user.preferences.updated",
      targetPath: `${Collections.users}/${caller.uid}`,
      targetId: caller.uid,
      before,
      after: data.preferences,
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });

    return {
      uid: caller.uid,
      ...(data.preferences === undefined ? {} : { preferences: data.preferences }),
      ...(incoming === undefined
        ? {}
        : {
            notificationPrefs: updates["notificationPrefs"] as NotificationPrefsMap,
            // True when the client tried to disable security in-app alerts.
            securityForced: incoming.securityForced,
          }),
    };
  },
);

/** Reads the stored map defensively (only plain per-category objects). */
function readStoredPrefs(value: unknown): NotificationPrefsMap {
  if (typeof value !== "object" || value === null) return {};
  const map: Record<string, Record<string, unknown>> = {};
  for (const [category, entry] of Object.entries(value)) {
    if (typeof entry === "object" && entry !== null) {
      map[category] = { ...(entry as Record<string, unknown>) };
    }
  }
  return map as NotificationPrefsMap;
}

/** Per-category merge; category objects are merged, not replaced. */
function mergePrefs(
  current: NotificationPrefsMap,
  incoming: NotificationPrefsMap,
): Record<string, Record<string, unknown>> {
  const merged: Record<string, Record<string, unknown>> = {};
  for (const [category, entry] of Object.entries(current)) {
    merged[category] = { ...(entry as Record<string, unknown>) };
  }
  for (const [category, entry] of Object.entries(incoming)) {
    merged[category] = { ...(merged[category] ?? {}), ...(entry as Record<string, unknown>) };
  }
  return merged;
}
