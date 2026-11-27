/** Push rules, token pruning/batching, quiet hours, digest aggregation. */
import { describe, expect, it } from "vitest";
import {
  FcmPushProvider,
  MAX_DEVICES_PER_USER,
  PRUNE_ERROR_CODES,
  readDevices,
  removeTokens,
  shouldSendPush,
  upsertDevice,
  type DeviceRecord,
} from "../../src/notifications/push";
import {
  digestWeekKey,
  digestDocumentId,
  digestEmailBody,
  digestEnabled,
  digestPushAllowed,
  summariseNotifications,
} from "../../src/notifications/digest";
import { isWithinQuietHours, type NotificationPrefsMap } from "../../src/notifications/prefs";

const at = (iso: string): number => Date.parse(iso);

describe("FCM token handling", () => {
  it("prunes only the documented permanent-failure codes", async () => {
    const provider = new FcmPushProvider(async (messages) => ({
      responses: messages.map((message) => {
        if (message.token === "dead-not-registered-token-123") {
          return { success: false, error: { code: "messaging/registration-token-not-registered" } };
        }
        if (message.token === "dead-invalid-token-123456") {
          return { success: false, error: { code: "messaging/invalid-registration-token" } };
        }
        if (message.token === "transient-failure-token-1") {
          return { success: false, error: { code: "messaging/internal-error" } };
        }
        return { success: true };
      }),
    }));
    const result = await provider.send([
      { token: "live-token-1234567890", title: "t", body: "b" },
      { token: "dead-not-registered-token-123", title: "t", body: "b" },
      { token: "dead-invalid-token-123456", title: "t", body: "b" },
      { token: "transient-failure-token-1", title: "t", body: "b" },
    ]);
    expect(result.sent).toBe(1);
    expect(result.failed).toBe(3);
    expect([...result.prunedTokens].sort()).toEqual([
      "dead-invalid-token-123456",
      "dead-not-registered-token-123",
    ]);
    expect(PRUNE_ERROR_CODES.has("messaging/internal-error")).toBe(false);
  });

  it("batches at 500 per sendEach call", async () => {
    const chunkSizes: number[] = [];
    const provider = new FcmPushProvider(async (messages) => {
      chunkSizes.push(messages.length);
      return { responses: messages.map(() => ({ success: true })) };
    });
    const messages = Array.from({ length: 1_200 }, (_, index) => ({
      token: `token-${index.toString().padStart(6, "0")}-padding`,
      title: "t",
      body: "b",
    }));
    const result = await provider.send(messages);
    expect(chunkSizes).toEqual([500, 500, 200]);
    expect(result.sent).toBe(1_200);
  });

  it("caps devices at 25, reports eviction and drops pruned tokens", () => {
    let devices: DeviceRecord[] = [];
    let evicted = false;
    for (let index = 0; index < 40; index += 1) {
      const result = upsertDevice(devices, {
        token: `token-${index.toString().padStart(6, "0")}-padding`,
        platform: "web",
        lastSeenAtMs: index,
      });
      devices = result.devices;
      evicted = evicted || result.evicted;
    }
    expect(evicted).toBe(true);
    expect(devices).toHaveLength(MAX_DEVICES_PER_USER);
    expect(devices[0]?.lastSeenAtMs).toBe(39);
    const underCap = upsertDevice([], {
      token: "token-under-cap-padding-000",
      platform: "web",
      lastSeenAtMs: 1,
    });
    expect(underCap.evicted).toBe(false);
    expect(underCap.devices).toHaveLength(1);
    const pruned = removeTokens(devices, new Set([devices[0]?.token ?? ""]));
    expect(pruned).toHaveLength(MAX_DEVICES_PER_USER - 1);
    expect(readDevices([{ token: "short" }, { token: "x".repeat(30) }])).toHaveLength(1);
  });
});

describe("push delivery windows", () => {
  const prefs: NotificationPrefsMap = {
    default: { push: true, quietHours: { startHour: 22, endHour: 6 } },
  };

  it("suppresses inside quiet hours including the midnight wrap", () => {
    expect(isWithinQuietHours({ startHour: 22, endHour: 6 }, at("2026-01-15T23:00:00Z"))).toBe(true);
    expect(isWithinQuietHours({ startHour: 22, endHour: 6 }, at("2026-01-15T02:00:00Z"))).toBe(true);
    expect(isWithinQuietHours({ startHour: 22, endHour: 6 }, at("2026-01-15T06:00:00Z"))).toBe(false);
    expect(isWithinQuietHours({ startHour: 13, endHour: 14 }, at("2026-01-15T13:30:00Z"))).toBe(true);
    expect(isWithinQuietHours({ startHour: 13, endHour: 14 }, at("2026-01-15T14:00:00Z"))).toBe(false);
  });

  it("delivers only with an opt-in token, and security bypasses quiet hours", () => {
    expect(
      shouldSendPush({ prefs, category: "agents", nowMs: at("2026-01-15T23:00:00Z"), hasToken: true }),
    ).toEqual({ deliver: false, reason: "quiet_hours" });
    expect(
      shouldSendPush({ prefs, category: "agents", nowMs: at("2026-01-15T12:00:00Z"), hasToken: true }).deliver,
    ).toBe(true);
    expect(
      shouldSendPush({ prefs, category: "agents", nowMs: at("2026-01-15T12:00:00Z"), hasToken: false }),
    ).toEqual({ deliver: false, reason: "no_device_token" });
    expect(
      shouldSendPush({ prefs, category: "security", nowMs: at("2026-01-15T23:00:00Z"), hasToken: true }),
    ).toEqual({ deliver: true, reason: "security_bypasses_quiet_hours" });
    // Security still needs a token — an alert with nowhere to go is not a send.
    expect(
      shouldSendPush({ prefs, category: "security", nowMs: at("2026-01-15T23:00:00Z"), hasToken: false }),
    ).toEqual({ deliver: false, reason: "no_device_token" });
    // No prefs at all means no push opt-in.
    expect(
      shouldSendPush({ prefs: undefined, category: "billing", nowMs: at("2026-01-15T12:00:00Z"), hasToken: true }),
    ).toEqual({ deliver: false, reason: "push_disabled" });
  });
});

describe("digest aggregation", () => {
  it("uses a deterministic per-user, per-ISO-week id", () => {
    const week = digestWeekKey(at("2026-01-05T07:00:00Z"));
    expect(week).toBe("2026-W02");
    expect(digestDocumentId("u1", week)).toBe(digestDocumentId("u1", week));
    expect(digestDocumentId("u1", week)).not.toBe(digestDocumentId("u2", week));
    expect(digestDocumentId("u1", week)).not.toBe(digestDocumentId("u1", "2026-W03"));
    expect(digestWeekKey(at("2025-12-31T23:59:00Z"))).toBe("2026-W01");
  });

  it("counts by kind, keeps the newest five, and skips empty digests", () => {
    const entries = [
      { notificationId: "n1", kind: "agent_run_failed", title: "Agent failed", createdAtMs: 5_000 },
      { notificationId: "n2", kind: "security_alert", title: "New device", createdAtMs: 4_000 },
      { notificationId: "n3", kind: "agent_run_failed", title: "Agent failed again", createdAtMs: 3_000 },
      { notificationId: "n4", kind: "payment_succeeded", title: "Payment", createdAtMs: 2_000 },
      { notificationId: "n5", kind: "billing", title: "Invoice", createdAtMs: 1_000 },
      { notificationId: "n6", kind: "billing", title: "Old", createdAtMs: 500 },
    ];
    const summary = summariseNotifications(entries);
    expect(summary.total).toBe(6);
    expect(summary.counts).toEqual({ agent_run_failed: 2, security_alert: 1, payment_succeeded: 1, billing: 2 });
    expect(summary.top.map((item) => item.notificationId)).toEqual(["n1", "n2", "n3", "n4", "n5"]);
    expect(digestEmailBody(summary, "https://example.com/unsubscribe?token=abc")).toContain("https://example.com/unsubscribe?token=abc");
    expect(summariseNotifications([]).total).toBe(0);
  });

  it("gates on the digest flag and push preference", () => {
    expect(digestEnabled(undefined)).toBe(false);
    expect(digestEnabled({ agents: { digest: true } })).toBe(true);
    expect(digestEnabled({ agents: { email: true } })).toBe(false);
    expect(digestPushAllowed({ default: { push: true } }, at("2026-01-15T12:00:00Z"))).toBe(true);
    expect(
      digestPushAllowed(
        { default: { push: true, quietHours: { startHour: 0, endHour: 8 } } },
        at("2026-01-15T07:00:00Z"),
      ),
    ).toBe(false);
  });
});
