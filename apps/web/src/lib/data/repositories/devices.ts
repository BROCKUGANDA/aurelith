"use client";

import { doc, getDoc } from "firebase/firestore";
import { z } from "zod";
import { getFirestoreDb } from "@/lib/firebase/firestore";
import { callFunction } from "@/lib/firebase/functions";
import { mapFirestoreError } from "@/lib/data/firestore-map";
import { AurelithError } from "@/lib/domain/errors";

/**
 * Device tokens for push.
 *
 * `users/{uid}.devices` is an array field (DATABASE.md §3: no subcollections),
 * readable by the owner via the self `get` rule. Registration and removal go
 * through `registerDeviceToken` / `removeDeviceToken`. The server keeps the 25
 * most recently seen tokens and silently evicts the oldest — there is no
 * over-cap error to render, which the page states instead of inventing one.
 */
export const MAX_DEVICES_PER_USER = 25;

export const deviceSchema = z.object({
  token: z.string().min(20).max(4096),
  platform: z.enum(["web", "ios", "android"]),
  lastSeenAtMs: z.number().int().nonnegative(),
});
export type DeviceRecord = z.infer<typeof deviceSchema>;

export const devicesSchema = z.array(deviceSchema);

export interface RegisterResult {
  readonly registered: boolean;
  readonly reason?: "profile_missing";
  readonly deviceCount?: number;
  readonly maxDevices?: number;
}

export interface RemoveResult {
  readonly removed: boolean;
  readonly deviceCount: number;
}

/** Tokens are credentials: show enough to identify one, never the whole string. */
export function maskToken(token: string): string {
  if (token.length <= 12) return "••••";
  return `${token.slice(0, 6)}…${token.slice(-4)}`;
}

export async function readDevices(uid: string): Promise<readonly DeviceRecord[]> {
  try {
    const snapshot = await getDoc(doc(getFirestoreDb(), "users", uid));
    if (!snapshot.exists()) return [];
    const parsed = devicesSchema.safeParse(snapshot.data()["devices"] ?? []);
    // A malformed array is reported, not silently treated as "no devices".
    if (!parsed.success) {
      throw new AurelithError("DOCUMENT_INVALID", { context: { reason: "devices_shape", operation: "devices.read" } });
    }
    return parsed.data;
  } catch (error) {
    throw mapFirestoreError(error, "devices.read");
  }
}

export async function registerDevice(token: string, platform: DeviceRecord["platform"]): Promise<RegisterResult> {
  return callFunction<{ token: string; platform: DeviceRecord["platform"] }, RegisterResult>("registerDeviceToken", {
    token: token.trim(),
    platform,
  });
}

export async function removeDevice(token: string): Promise<RemoveResult> {
  return callFunction<{ token: string }, RemoveResult>("removeDeviceToken", { token });
}
