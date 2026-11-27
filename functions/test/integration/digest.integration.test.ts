/** Weekly digest idempotency and empty-digest skip. */
 import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
 import { getDb } from "../../src/lib/firebase";
import { digestWeekKey, digestDocumentId, runDigestForUser } from "../../src/notifications/digest";
import type { EmailProvider } from "../../src/notifications/email";
import type { PushProvider } from "../../src/notifications/push";

const db = () => getDb();
const DAY = Date.UTC(2026, 0, 15, 7, 0, 0);

function fakeEmail(): { provider: EmailProvider; sent: Array<{ to: string; subject: string }> } {
  const sent: Array<{ to: string; subject: string }> = [];
  return {
    sent,
    provider: {
      id: "smtp",
      configured: true,
      send: async (message) => {
        sent.push({ to: message.to, subject: message.subject });
        return { provider: "smtp", messageId: `msg-${sent.length}` };
      },
    },
  };
}

function fakePush(): { provider: PushProvider; sends: number } {
  const state = { sends: 0 };
  return {
    get sends() {
      return state.sends;
    },
    provider: {
      id: "fcm",
      configured: true,
      send: async (messages) => {
        state.sends += 1;
        return { provider: "fcm", sent: messages.length, failed: 0, prunedTokens: [] };
      },
    } as PushProvider,
  } as { provider: PushProvider; sends: number };
}

async function wipe(): Promise<void> {
  for (const name of ["users", "notifications", "digest_markers"] as const) {
    const snap = await db().collection(name).get();
    await Promise.all(snap.docs.map((doc) => db().recursiveDelete(doc.ref)));
  }
}

async function seedUser(uid: string, withNotifications: boolean): Promise<void> {
  const now = new Date(DAY - 3_600_000);
  await db().collection("users").doc(uid).set({
    uid,
    email: `${uid}@example.com`,
    status: "active",
    notificationPrefs: { agents: { digest: true, email: true }, default: { push: true } },
    devices: [{ token: `${uid}-fcm-token-padding-000000`, platform: "web", lastSeenAtMs: DAY }],
    createdAt: now,
    updatedAt: now,
  });
  if (!withNotifications) return;
  for (let index = 0; index < 3; index += 1) {
    await db().collection("notifications").doc(`seed-${uid}-${index}`).set({
      notificationId: `seed-${uid}-${index}`,
      uid,
      orgId: null,
      kind: index === 0 ? "agent_run_failed" : index === 1 ? "security_alert" : "payment_succeeded",
      category: "agents",
      title: `Update ${index}`,
      body: `Body ${index}`,
      data: {},
      readAt: null,
      channels: { inApp: true },
      createdAt: new Date(DAY - (index + 1) * 60_000),
      updatedAt: now,
    });
  }
}

beforeAll(() => {
  expect(process.env["FIRESTORE_EMULATOR_HOST"]).toBeDefined();
});
beforeEach(wipe);
afterAll(wipe);

describe("weekly digest", () => {
  it("sends once per ISO week and is idempotent on a second run", async () => {
    await seedUser("digest-user", true);
    const email = fakeEmail();
    const push = fakePush();

    const first = await runDigestForUser("digest-user", {
      nowMs: DAY,
      emailProvider: email.provider,
      pushProvider: push.provider,
    });
    expect(first).toBe("sent");
    expect(email.sent).toHaveLength(1);
    expect(email.sent[0]?.subject).toContain("3 updates");
    expect(push.sends).toBe(1);

    const marker = await db()
      .collection("digest_markers")
      .doc(digestDocumentId("digest-user", digestWeekKey(DAY)))
      .get();
    expect(marker.exists).toBe(true);
    expect(marker.get("markerId")).toBeDefined();
    expect(marker.get("channels.email")).toBe("sent");
    expect(marker.get("channels.push")).toBe("sent");

    const user = await db().collection("users").doc("digest-user").get();
    const digestSentAt = user.get("digestSentAt") as { toMillis(): number };
    expect(digestSentAt.toMillis()).toBe(DAY);

    const second = await runDigestForUser("digest-user", {
      nowMs: DAY + 10 * 60_000,
      emailProvider: email.provider,
      pushProvider: push.provider,
    });
    expect(second).toBe("skipped_duplicate");
    expect(email.sent).toHaveLength(1);
    expect(push.sends).toBe(1);
  });

  it("skips a user with nothing unread", async () => {
    await seedUser("digest-empty", false);
    const email = fakeEmail();
    const outcome = await runDigestForUser("digest-empty", {
      nowMs: DAY,
      emailProvider: email.provider,
      pushProvider: fakePush().provider,
    });
    expect(outcome).toBe("skipped_empty");
    expect(email.sent).toHaveLength(0);
    const marker = await db()
      .collection("digest_markers")
      .doc(digestDocumentId("digest-empty", digestWeekKey(DAY)))
      .get();
    expect(marker.exists).toBe(false);
  });
});
