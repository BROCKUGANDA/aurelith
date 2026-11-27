/** B2: push is part of the notification fan-out, with security bypass. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "../../src/lib/firebase";
import { createNotification } from "../../src/notifications/create";
import type { EmailProvider } from "../../src/notifications/email";
import type { PushProvider } from "../../src/notifications/push";
import type { CallableRequest } from "firebase-functions/v2/https";
import { registerDeviceToken } from "../../src/notifications/devices";
import { MAX_DEVICES_PER_USER } from "../../src/notifications/push";

const UID = "push-user";
const NOW = Date.UTC(2026, 0, 15, 12, 0, 0);
const db = () => getDb();

function call(uid: string, data: Record<string, unknown>): CallableRequest<unknown> {
  return {
    data,
    auth: { uid, token: { sub: uid, email: `${uid}@example.com`, email_verified: true }, rawToken: "t" },
    rawRequest: { header: () => undefined, ip: "127.0.0.1" },
  } as unknown as CallableRequest<unknown>;
}

function email(): { provider: EmailProvider; sent: number } {
  const state = { sent: 0 };
  return {
    get sent() {
      return state.sent;
    },
    provider: {
      id: "smtp",
      configured: true,
      send: async () => {
        state.sent += 1;
        return { provider: "smtp", messageId: `m-${state.sent}` };
      },
    } as EmailProvider,
  } as { provider: EmailProvider; sent: number };
}

function push(): { provider: PushProvider; calls: number; messages: number } {
  const state = { calls: 0, messages: 0 };
  return {
    get calls() {
      return state.calls;
    },
    get messages() {
      return state.messages;
    },
    provider: {
      id: "fcm",
      configured: true,
      send: async (messages) => {
        state.calls += 1;
        state.messages += messages.length;
        return { provider: "fcm", sent: messages.length, failed: 0, prunedTokens: [] };
      },
    } as PushProvider,
  } as { provider: PushProvider; calls: number; messages: number };
}

async function wipe(): Promise<void> {
  for (const name of ["users", "notifications"]) {
    const snap = await db().collection(name).get();
    await Promise.all(snap.docs.map((doc) => db().recursiveDelete(doc.ref)));
  }
}

beforeAll(() => expect(process.env["FIRESTORE_EMULATOR_HOST"]).toBeDefined());
beforeEach(async () => {
  await wipe();
  await db().collection("users").doc(UID).set({
    uid: UID,
    email: "push@example.com",
    status: "active",
    devices: [
      { token: "token-aaaaaaaaaaaaaaaa-1", platform: "web", lastSeenAtMs: NOW },
      { token: "token-bbbbbbbbbbbbbbbb-2", platform: "ios", lastSeenAtMs: NOW },
    ],
    notificationPrefs: {},
    createdAt: new Date(NOW),
    updatedAt: new Date(NOW),
  });
});
afterAll(wipe);

describe("notification push fan-out", () => {
  it("sends exactly one push for a payment notification when push is enabled", async () => {
    const fakePush = push();
    const outcome = await createNotification({
      uid: UID,
      kind: "payment_succeeded",
      data: { orgName: "Acme", planKey: "pro", amountMinor: 2500, currency: "usd" },
      idempotencyKey: "push-enabled",
      nowMs: NOW,
      correlationId: "c1",
      emailProvider: email().provider,
      pushProvider: fakePush.provider,
      prefsOverride: { billing: { push: true, email: true } },
    });
    expect(fakePush.calls).toBe(1);
    expect(fakePush.messages).toBe(2);
    expect(outcome.push).toBe("sent");
  });

  it("sends no push when push is disabled", async () => {
    const fakePush = push();
    const outcome = await createNotification({
      uid: UID,
      kind: "payment_succeeded",
      data: { orgName: "Acme", planKey: "pro", amountMinor: 2500, currency: "usd" },
      idempotencyKey: "push-disabled",
      nowMs: NOW,
      correlationId: "c2",
      emailProvider: email().provider,
      pushProvider: fakePush.provider,
      prefsOverride: { billing: { push: false } },
    });
    expect(fakePush.calls).toBe(0);
    expect(outcome.push).toBe("push_disabled");
  });

  it("lets security notifications bypass quiet hours", async () => {
    const fakePush = push();
    const outcome = await createNotification({
      uid: UID,
      kind: "security_alert",
      data: { event: "new_device", atMs: NOW },
      idempotencyKey: "push-security",
      nowMs: NOW,
      correlationId: "c3",
      emailProvider: email().provider,
      pushProvider: fakePush.provider,
      prefsOverride: {
        security: { push: true, quietHours: { startHour: 0, endHour: 23 } },
        default: { quietHours: { startHour: 0, endHour: 23 } },
      },
    });
    expect(fakePush.calls).toBe(1);
    expect(outcome.push).toBe("sent");
  });
});

describe("device registration cap", () => {
  it("reports evicted=false under the cap and true when the oldest device is dropped", async () => {
    const underCap = (await registerDeviceToken.run(call(UID, {
      token: "token-cccccccccccccccc-3",
      platform: "web",
    }))) as { deviceCount: number; maxDevices: number; evicted: boolean };
    expect(underCap.evicted).toBe(false);
    expect(underCap.deviceCount).toBe(3);

    const full = Array.from({ length: MAX_DEVICES_PER_USER }, (_, index) => ({
      token: `token-cap-${String(index).padStart(6, "0")}-padding`,
      platform: "web" as const,
      lastSeenAtMs: NOW + index,
    }));
    await db().collection("users").doc(UID).update({ devices: full });

    const evicted = (await registerDeviceToken.run(call(UID, {
      token: "token-new-device-0000000000",
      platform: "android",
    }))) as { deviceCount: number; maxDevices: number; evicted: boolean };
    expect(evicted.evicted).toBe(true);
    expect(evicted.deviceCount).toBe(MAX_DEVICES_PER_USER);
    expect(evicted.maxDevices).toBe(MAX_DEVICES_PER_USER);

    const stored = await db().collection("users").doc(UID).get();
    const devices = stored.get("devices") as Array<Record<string, unknown>>;
    expect(devices).toHaveLength(MAX_DEVICES_PER_USER);
    expect(devices[0]?.["token"]).toBe("token-new-device-0000000000");
    expect(devices.some((device) => device["token"] === "token-cap-000000-padding")).toBe(false);
  });
});
