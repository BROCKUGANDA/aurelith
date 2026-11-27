/**
 * Push transport (FCM) behind a provider interface, mirroring `EmailProvider`.
 *
 * Device tokens live on `users/{uid}.devices[{ token, platform, lastSeenAt }]`
 * (bounded to 25). Tokens are pruned on the documented FCM permanent-failure
 * codes; transient failures are retried by FCM, not by us.
 *
 * Delivery rules:
 *   - push requires an explicit opt-in (`notificationPrefs.<category>.push`);
 *   - quiet hours suppress push (same UTC windows as email, midnight wrap
 *     included);
 *   - **security** notifications bypass quiet hours and the push preference, but
 *     still need a registered token — a security alert the user could silence is
 *     not an alert (§3.1).
 */
import { getMessaging } from "firebase-admin/messaging";
import { ConfigurationError } from "../lib/errors";
import { isWithinQuietHours, shouldDeliver, type NotificationPrefsMap } from "./prefs";
import type { NotificationCategory } from "./templates";

export const MAX_DEVICES_PER_USER = 25;
export const FCM_BATCH_SIZE = 500;

/** Permanent token failures that mean "remove this token". */
export const PRUNE_ERROR_CODES: ReadonlySet<string> = new Set([
  "messaging/registration-token-not-registered",
  "messaging/invalid-registration-token",
]);

export interface DeviceRecord {
  readonly token: string;
  readonly platform: "web" | "ios" | "android";
  readonly lastSeenAtMs: number;
}

export interface PushMessage {
  readonly token: string;
  readonly title: string;
  readonly body: string;
  readonly data?: Readonly<Record<string, string>>;
}

export interface PushSendResult {
  readonly provider: "fcm" | "disabled";
  readonly sent: number;
  readonly failed: number;
  readonly prunedTokens: readonly string[];
}

export interface PushProvider {
  readonly id: "fcm" | "disabled";
  readonly configured: boolean;
  send(messages: readonly PushMessage[]): Promise<PushSendResult>;
}

export class DisabledPushProvider implements PushProvider {
  readonly id = "disabled" as const;
  readonly configured = false;
  async send(): Promise<PushSendResult> {
    throw new ConfigurationError(
      "AURELITH_PUSH_ENABLED",
      "required to send push notifications (set AURELITH_PUSH_ENABLED=true with ADC credentials)",
    );
  }
}

export type FcmSendEach = (
  messages: ReadonlyArray<{
    token: string;
    notification: { title: string; body: string };
    data?: Record<string, string>;
  }>,
) => Promise<{ responses: ReadonlyArray<{ success: boolean; error?: { code?: string } }> }>;

export class FcmPushProvider implements PushProvider {
  readonly id = "fcm" as const;
  readonly configured = true;
  readonly #sendEach: FcmSendEach;

  constructor(sendEachImpl?: FcmSendEach) {
    this.#sendEach =
      sendEachImpl ??
      ((messages) =>
        getMessaging().sendEach(
          messages.map((message) => ({
            token: message.token,
            notification: message.notification,
            ...(message.data === undefined ? {} : { data: message.data }),
          })),
        ));
  }

  async send(messages: readonly PushMessage[]): Promise<PushSendResult> {
    const pruned: string[] = [];
    let sent = 0;
    let failed = 0;
    for (let index = 0; index < messages.length; index += FCM_BATCH_SIZE) {
      const chunk = messages.slice(index, index + FCM_BATCH_SIZE);
      const response = await this.#sendEach(
        chunk.map((message) => ({
          token: message.token,
          notification: { title: message.title, body: message.body },
          ...(message.data === undefined ? {} : { data: { ...message.data } }),
        })),
      );
      response.responses.forEach((result, offset) => {
        if (result.success) {
          sent += 1;
          return;
        }
        failed += 1;
        const code = result.error?.code;
        if (code !== undefined && PRUNE_ERROR_CODES.has(code)) {
          const token = chunk[offset]?.token;
          if (token !== undefined) pruned.push(token);
        }
      });
    }
    return { provider: "fcm", sent, failed, prunedTokens: [...new Set(pruned)] };
  }
}

export interface PushEnv {
  readonly AURELITH_PUSH_ENABLED?: string;
}

export function createPushProvider(env: PushEnv = process.env as PushEnv): PushProvider {
  return env.AURELITH_PUSH_ENABLED === "true" ? new FcmPushProvider() : new DisabledPushProvider();
}

/** Reads and dedupes `users.devices` without trusting its shape. */
export function readDevices(value: unknown): DeviceRecord[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const devices: DeviceRecord[] = [];
  for (const entry of value) {
    if (devices.length >= MAX_DEVICES_PER_USER) break;
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const token = typeof record["token"] === "string" ? record["token"].trim() : "";
    if (token.length < 20 || token.length > 4096 || seen.has(token)) continue;
    seen.add(token);
    const platform = record["platform"];
    devices.push({
      token,
      platform: platform === "ios" || platform === "android" ? platform : "web",
      lastSeenAtMs: typeof record["lastSeenAtMs"] === "number" ? record["lastSeenAtMs"] : 0,
    });
  }
  return devices;
}

/** Cap enforcement + upsert for the device-registration callable. */
export interface UpsertDeviceResult {
  readonly devices: DeviceRecord[];
  /** True when the cap forced the oldest device out. */
  readonly evicted: boolean;
}

export function upsertDevice(
  devices: readonly DeviceRecord[],
  next: DeviceRecord,
): UpsertDeviceResult {
  const withoutToken = devices.filter((device) => device.token !== next.token);
  const merged = [next, ...withoutToken].sort((left, right) => right.lastSeenAtMs - left.lastSeenAtMs);
  const capped = merged.slice(0, MAX_DEVICES_PER_USER);
  return { devices: capped, evicted: merged.length > capped.length };
}

export function removeTokens(
  devices: readonly DeviceRecord[],
  tokens: ReadonlySet<string>,
): DeviceRecord[] {
  return devices.filter((device) => !tokens.has(device.token));
}

export function shouldSendPush(params: {
  readonly prefs: NotificationPrefsMap | undefined;
  readonly category: NotificationCategory;
  readonly nowMs: number;
  readonly hasToken: boolean;
}): { readonly deliver: boolean; readonly reason: string } {
  if (!params.hasToken) return { deliver: false, reason: "no_device_token" };
  if (params.category === "security") {
    return { deliver: true, reason: "security_bypasses_quiet_hours" };
  }
  if (params.prefs === undefined) return { deliver: false, reason: "push_disabled" };
  if (isWithinQuietHours(quietFor(params.prefs, params.category), params.nowMs)) {
    // shouldDeliver already applies the opt-in; call it so both agree.
    return shouldDeliver({
      prefs: params.prefs,
      category: params.category,
      channel: "push",
      nowMs: params.nowMs,
    });
  }
  return shouldDeliver({
    prefs: params.prefs,
    category: params.category,
    channel: "push",
    nowMs: params.nowMs,
  });
}

function quietFor(prefs: NotificationPrefsMap, category: NotificationCategory): { startHour: number; endHour: number } | undefined {
  const specific = prefs[category]?.quietHours;
  if (specific !== undefined) return specific;
  return prefs["default"]?.quietHours;
}

export interface PushDispatchOutcome {
  readonly delivered: number;
  readonly prunedTokens: readonly string[];
  readonly reason?: string;
}

/**
 * Sends one push to a user if the rules allow it. Pruning is returned, not
 * applied — the caller owns the user document write (transactional).
 */
export async function sendPushToUser(params: {
  readonly devices: readonly DeviceRecord[];
  readonly prefs: NotificationPrefsMap | undefined;
  readonly category: NotificationCategory;
  readonly title: string;
  readonly body: string;
  readonly data?: Readonly<Record<string, string>>;
  readonly nowMs: number;
  readonly provider: PushProvider;
}): Promise<PushDispatchOutcome> {
  const decision = shouldSendPush({
    prefs: params.prefs,
    category: params.category,
    nowMs: params.nowMs,
    hasToken: params.devices.length > 0,
  });
  if (!decision.deliver) return { delivered: 0, prunedTokens: [], reason: decision.reason };
  if (!params.provider.configured) {
    return { delivered: 0, prunedTokens: [], reason: "push_not_configured" };
  }
  const messages = params.devices.slice(0, MAX_DEVICES_PER_USER).map((device) => ({
    token: device.token,
    title: params.title,
    body: params.body,
    ...(params.data === undefined ? {} : { data: params.data }),
  }));
  const result = await params.provider.send(messages);
  return { delivered: result.sent, prunedTokens: result.prunedTokens };
}
