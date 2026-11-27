/** Device registration for push (bounded to 25 tokens per user). */
import { z } from "zod";
import { Collections, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { MAX_DEVICES_PER_USER, readDevices, removeTokens, upsertDevice } from "./push";

const registerSchema = z
  .object({
    token: z.string().trim().min(20).max(4096),
    platform: z.enum(["web", "ios", "android"]).default("web"),
  })
  .strict();

const removeSchema = z.object({ token: z.string().trim().min(20).max(4096) }).strict();

export const registerDeviceToken = defineCallable(
  { timeoutSeconds: 20 },
  registerSchema,
  async ({ caller, data, nowMs }) => {
    const ref = getDb().collection(Collections.users).doc(caller.uid);
    const snap = await ref.get();
    if (!snap.exists) {
      // The profile bootstrap creates the document; a device before that is a bug.
      return { registered: false, reason: "profile_missing" as const };
    }
    const upsert = upsertDevice(readDevices(snap.get("devices")), {
      token: data.token,
      platform: data.platform,
      lastSeenAtMs: nowMs,
    });
    await ref.update({ devices: upsert.devices, updatedAt: new Date(nowMs) });
    if (upsert.evicted) {
      // Documented policy: the oldest device is silently evicted at the cap;
      // this makes the eviction visible in logs/response instead of a surprise.
      console.log(
        JSON.stringify({
          severity: "WARNING",
          message: "device_token_evicted",
          uid: caller.uid,
          maxDevices: MAX_DEVICES_PER_USER,
        }),
      );
    }
    return {
      registered: true,
      deviceCount: upsert.devices.length,
      maxDevices: MAX_DEVICES_PER_USER,
      evicted: upsert.evicted,
    };
  },
);

export const removeDeviceToken = defineCallable(
  { timeoutSeconds: 20 },
  removeSchema,
  async ({ caller, data, nowMs }) => {
    const ref = getDb().collection(Collections.users).doc(caller.uid);
    const snap = await ref.get();
    if (!snap.exists) return { removed: false };
    const current = readDevices(snap.get("devices"));
    const next = removeTokens(current, new Set([data.token]));
    await ref.update({ devices: next, updatedAt: new Date(nowMs) });
    return { removed: next.length < current.length, deviceCount: next.length };
  },
);
