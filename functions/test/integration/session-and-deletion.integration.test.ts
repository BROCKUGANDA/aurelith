/** Account deletion cancellation + session revocation against the emulator. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { getDb } from "../../src/lib/firebase";
import { cancelAccountDeletion } from "../../src/privacy/deletion";
import { revokeSessions, setSessionRevokerForTests } from "../../src/modules/sessions";

const UID = "user-sessions";
const DAY = 24 * 60 * 60 * 1000;

const db = () => getDb();

function call(uid: string | null): CallableRequest<unknown> {
  const base = { data: {}, rawRequest: { header: () => undefined, ip: "127.0.0.1" } };
  return (
    uid === null
      ? base
      : {
          ...base,
          auth: { uid, token: { sub: uid, email: `${uid}@example.com`, email_verified: true }, rawToken: "t" },
        }
  ) as unknown as CallableRequest<unknown>;
}

function wireCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("details" in error)) return undefined;
  const details = (error as { details?: { code?: unknown } }).details;
  return typeof details?.code === "string" ? details.code : undefined;
}

async function wipe(): Promise<void> {
  for (const name of ["users", "audit_events", "rate_limits"]) {
    const snap = await db().collection(name).get();
    await Promise.all(snap.docs.map((doc) => db().recursiveDelete(doc.ref)));
  }
}

async function seedProfile(overrides: Record<string, unknown> = {}): Promise<void> {
  const now = new Date();
  await db().collection("users").doc(UID).set({
    uid: UID,
    email: "sessions@example.com",
    emailVerified: true,
    status: "active",
    notificationPrefs: {},
    createdAt: now,
    updatedAt: now,
    ...overrides,
  });
}

let revokedUids: string[] = [];

beforeAll(() => {
  expect(process.env["FIRESTORE_EMULATOR_HOST"]).toBeDefined();
  setSessionRevokerForTests(async (uid: string) => {
    revokedUids.push(uid);
  });
});

beforeEach(async () => {
  revokedUids = [];
  await wipe();
  await seedProfile();
});

afterAll(async () => {
  setSessionRevokerForTests(null);
  await wipe();
});

describe("cancelAccountDeletion", () => {
  it("restores an account inside the grace window and clears the schedule", async () => {
    const requestedAtMs = Date.now() - DAY;
    await seedProfile({ status: "pendingDeletion", deletionRequestedAtMs: requestedAtMs });

    const result = (await cancelAccountDeletion.run(call(UID))) as {
      status: string;
      alreadyCancelled: boolean;
      cancelledAtMs: number;
    };
    expect(result.status).toBe("active");
    expect(result.alreadyCancelled).toBe(false);
    expect(typeof result.cancelledAtMs).toBe("number");

    const user = await db().collection("users").doc(UID).get();
    expect(user.get("status")).toBe("active");
    expect(user.get("deletionRequestedAtMs")).toBeNull();
    expect(user.get("deletionCancelledAtMs")).toBe(result.cancelledAtMs);

    const audit = await db().collection("audit_events").where("action", "==", "account.deletion.cancelled").get();
    expect(audit.size).toBe(1);

    // Idempotent: a second cancel is a no-op success.
    const again = (await cancelAccountDeletion.run(call(UID))) as { alreadyCancelled: boolean };
    expect(again.alreadyCancelled).toBe(true);
  });

  it("refuses after the 30-day deadline and leaves the profile pending", async () => {
    await seedProfile({ status: "pendingDeletion", deletionRequestedAtMs: Date.now() - 31 * DAY });
    let caught: unknown;
    try {
      await cancelAccountDeletion.run(call(UID));
    } catch (error) {
      caught = error;
    }
    expect(wireCode(caught)).toBe("DOCUMENT_INVALID");
    const user = await db().collection("users").doc(UID).get();
    expect(user.get("status")).toBe("pendingDeletion");
  });

  it("requires an authenticated caller", async () => {
    let caught: unknown;
    try {
      await cancelAccountDeletion.run(call(null));
    } catch (error) {
      caught = error;
    }
    expect(wireCode(caught)).toBe("AUTH_REQUIRED");
  });
});

describe("revokeSessions", () => {
  it("revokes the caller's refresh tokens and audits, stating the ID-token caveat", async () => {
    const result = (await revokeSessions.run(call(UID))) as { revokedAtMs: number; note: string };
    expect(typeof result.revokedAtMs).toBe("number");
    expect(result.note).toContain("Refresh tokens revoked");
    expect(result.note).toContain("stays valid until it expires");
    expect(revokedUids).toEqual([UID]);

    const audit = await db().collection("audit_events").where("action", "==", "user.sessions.revoked").get();
    expect(audit.size).toBe(1);
    expect(audit.docs[0]?.get("targetId")).toBe(UID);
  });

  it("requires an authenticated caller", async () => {
    let caught: unknown;
    try {
      await revokeSessions.run(call(null));
    } catch (error) {
      caught = error;
    }
    expect(wireCode(caught)).toBe("AUTH_REQUIRED");
    expect(revokedUids).toEqual([]);
  });
});
