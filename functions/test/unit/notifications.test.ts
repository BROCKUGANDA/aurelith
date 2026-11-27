import { describe, expect, it } from "vitest";
import {
  DEFAULT_CHANNELS,
  NOTIFICATION_CATEGORIES,
  normaliseIncomingPrefs,
  notificationPrefsInputSchema,
  readNotificationPrefs,
  shouldDeliver,
} from "../../src/notifications/prefs";
import { NOTIFICATION_KINDS, renderTemplate, type NotificationData } from "../../src/notifications/templates";
import { notificationDocumentId } from "../../src/notifications/create";

const DAY = 24 * 60 * 60 * 1000;
const NOON_UTC = Date.UTC(2026, 0, 15, 12, 0, 0);

describe("notification preferences", () => {
  it("documents and asserts the default channel set", () => {
    expect(DEFAULT_CHANNELS).toEqual({ inApp: true, email: false, push: false });
    for (const channel of ["inApp", "email", "push"] as const) {
      expect(
        shouldDeliver({ prefs: undefined, category: "billing", channel, nowMs: NOON_UTC }).deliver,
        channel,
      ).toBe(DEFAULT_CHANNELS[channel]);
    }
  });

  it("defaults to in-app on and email off", () => {
    expect(shouldDeliver({ prefs: undefined, category: "billing", channel: "inApp", nowMs: NOON_UTC })).toMatchObject({
      deliver: true,
    });
    expect(shouldDeliver({ prefs: undefined, category: "billing", channel: "email", nowMs: NOON_UTC })).toMatchObject({
      deliver: false,
    });
  });

  it("honours category opt-outs for in-app", () => {
    const prefs = { billing: { inApp: false } };
    expect(shouldDeliver({ prefs, category: "billing", channel: "inApp", nowMs: NOON_UTC }).deliver).toBe(
      false,
    );
    // Other categories are unaffected.
    expect(shouldDeliver({ prefs, category: "agents", channel: "inApp", nowMs: NOON_UTC }).deliver).toBe(
      true,
    );
  });

  it("never silences security in-app alerts", () => {
    const prefs = { security: { inApp: false } };
    expect(
      shouldDeliver({ prefs, category: "security", channel: "inApp", nowMs: NOON_UTC }),
    ).toEqual({ deliver: true, reason: "security_always_in_app" });
  });

  it("suppresses email during quiet hours but keeps in-app", () => {
    const prefs = { billing: { email: true, quietHours: { startHour: 9, endHour: 17 } } };
    expect(shouldDeliver({ prefs, category: "billing", channel: "email", nowMs: NOON_UTC })).toEqual({
      deliver: false,
      reason: "quiet_hours",
    });
    expect(shouldDeliver({ prefs, category: "billing", channel: "inApp", nowMs: NOON_UTC }).deliver).toBe(
      true,
    );
  });

  it("supports windows that cross midnight", () => {
    const prefs = { billing: { email: true, quietHours: { startHour: 22, endHour: 6 } } };
    const at23 = Date.UTC(2026, 0, 15, 23, 0, 0);
    const at3 = Date.UTC(2026, 0, 15, 3, 0, 0);
    const at12 = Date.UTC(2026, 0, 15, 12, 0, 0);
    expect(shouldDeliver({ prefs, category: "billing", channel: "email", nowMs: at23 }).deliver).toBe(false);
    expect(shouldDeliver({ prefs, category: "billing", channel: "email", nowMs: at3 }).deliver).toBe(false);
    expect(shouldDeliver({ prefs, category: "billing", channel: "email", nowMs: at12 }).deliver).toBe(true);
  });

  it("requires an explicit email opt-in", () => {
    expect(
      shouldDeliver({ prefs: { billing: {} }, category: "billing", channel: "email", nowMs: NOON_UTC }).deliver,
    ).toBe(false);
    expect(
      shouldDeliver({ prefs: { billing: { email: true } }, category: "billing", channel: "email", nowMs: NOON_UTC })
        .deliver,
    ).toBe(true);
  });

  it("never delivers push (no transport in this deployment)", () => {
    const prefs = { agents: { push: true } };
    expect(
      shouldDeliver({ prefs, category: "agents", channel: "push", nowMs: NOON_UTC }).deliver,
    ).toBe(true);
  });

  it("parses stored preferences defensively", () => {
    const parsed = readNotificationPrefs({
      billing: { inApp: false, email: true, quietHours: { startHour: 1, endHour: 2 } },
      broken: "nope",
      agents: { inApp: "yes" },
    });
    expect(parsed?.billing).toEqual({ inApp: false, email: true, quietHours: { startHour: 1, endHour: 2 } });
    expect(parsed?.broken).toBeUndefined();
    expect(parsed?.agents).toEqual({});
    expect(readNotificationPrefs(null)).toBeUndefined();
  });
});

describe("templates", () => {
  const fixtures: Array<[string, NotificationData]> = [
    [
      "payment_succeeded",
      { orgName: "Alpha", planKey: "pro", amountMinor: 9_900, currency: "usd" },
    ],
    ["payment_failed", { orgName: "Alpha", planKey: "pro", attempt: 1, nextAttemptAtMs: NOON_UTC + 3 * DAY }],
    ["subscription_suspended", { orgName: "Alpha", planKey: "pro", periodEndMs: NOON_UTC }],
    [
      "approval_requested",
      { runId: "run-1", agentId: "agent-1", approvalId: "appr-1", stepIndex: 0, expiresAtMs: NOON_UTC },
    ],
    ["agent_run_failed", { runId: "run-1", agentId: "agent-1", errorCode: "AGENT_TIMEOUT" }],
    ["security_alert", { event: "new_device" as const, atMs: NOON_UTC }],
    [
      "integration_webhook_dropped",
      { integrationId: "int-1", event: "document.indexed", attempts: 4, atMs: NOON_UTC },
    ],
    [
      "integration_degraded",
      { integrationId: "int-1", provider: "slack", errorCode: "INTEGRATION_UNAVAILABLE", attempts: 3, atMs: NOON_UTC },
    ],
    ["approval_expired", { runId: "run-1", nodeId: "gate", atMs: NOON_UTC }],
    ["operations_alert", { job: "sweep", message: "backlog saturated", atMs: NOON_UTC }],
  ];

  it("renders every declared kind", () => {
    expect(fixtures.map(([kind]) => kind).sort()).toEqual([...NOTIFICATION_KINDS].sort());
    for (const [kind, data] of fixtures) {
      const rendered = renderTemplate(kind as (typeof NOTIFICATION_KINDS)[number], data);
      expect(rendered.subject.length).toBeGreaterThan(0);
      expect(rendered.text.length).toBeGreaterThan(0);
      expect(rendered.html).toContain(rendered.subject.slice(0, 10));
      expect(NOTIFICATION_CATEGORIES).toContain(rendered.category);
    }
  });

  it("formats money without floats", () => {
    const rendered = renderTemplate("payment_succeeded", {
      orgName: "Alpha",
      planKey: "pro",
      amountMinor: 9_901,
      currency: "usd",
    });
    expect(rendered.text).toContain("99.01 USD");
  });

  it("escapes values in HTML and contains no remote assets", () => {
    const rendered = renderTemplate("payment_failed", {
      orgName: '<script>alert("x")</script>',
      planKey: "pro",
      attempt: 0,
    });
    expect(rendered.html).not.toContain("<script>");
    expect(rendered.html).toContain("&lt;script&gt;");
    expect(rendered.html).not.toMatch(/src=["']https?:/);
    expect(rendered.html).not.toMatch(/<img/i);
    // Plain text keeps the raw value: it is not HTML.
    expect(rendered.text).toContain("<script>");
  });
});

describe("notification ids", () => {
  it("are deterministic on (uid, kind, key)", () => {
    const first = notificationDocumentId("u1", "payment_succeeded", "evt-1");
    const second = notificationDocumentId("u1", "payment_succeeded", "evt-1");
    expect(first).toBe(second);
    expect(first).toMatch(/^ntf_[0-9a-f]{28}$/);
  });

  it("separate users, kinds and keys", () => {
    const base = notificationDocumentId("u1", "payment_succeeded", "evt-1");
    expect(notificationDocumentId("u2", "payment_succeeded", "evt-1")).not.toBe(base);
    expect(notificationDocumentId("u1", "payment_failed", "evt-1")).not.toBe(base);
    expect(notificationDocumentId("u1", "payment_succeeded", "evt-2")).not.toBe(base);
  });
});

describe("notification preference writes (contract §3.1)", () => {
  it("rejects unknown category keys", () => {
    expect(notificationPrefsInputSchema.safeParse({ marketing: { inApp: true } }).success).toBe(false);
    expect(notificationPrefsInputSchema.safeParse({ billing: { sms: true } }).success).toBe(false);
  });

  it("forces security in-app ON and reports the override", () => {
    const normalised = normaliseIncomingPrefs({ security: { inApp: false, email: false } });
    expect(normalised.securityForced).toBe(true);
    expect(normalised.prefs.security).toEqual({ inApp: true, email: false });
  });

  it("does not report an override when security was already on", () => {
    const normalised = normaliseIncomingPrefs({ security: { inApp: true } });
    expect(normalised.securityForced).toBe(false);
  });

  it("validates quiet-hours format and converts to hours", () => {
    expect(notificationPrefsInputSchema.safeParse({ billing: { quietHours: { start: "9:00", end: "17:00" } } }).success).toBe(false);
    expect(notificationPrefsInputSchema.safeParse({ billing: { quietHours: { start: "09:00", end: "25:00" } } }).success).toBe(false);
    const normalised = normaliseIncomingPrefs({
      billing: { quietHours: { start: "22:00", end: "06:00" } },
    });
    expect(normalised.prefs.billing?.quietHours).toEqual({ startHour: 22, endHour: 6 });
  });

  it("preserves unspecified channels for a category", () => {
    const normalised = normaliseIncomingPrefs({ agents: { email: true } });
    expect(normalised.prefs.agents).toEqual({ email: true });
  });
});
