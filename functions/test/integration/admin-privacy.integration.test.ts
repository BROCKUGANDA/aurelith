/**
 * Platform admin + privacy flows against the emulators.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { CallableRequest } from "firebase-functions/v2/https";
import { getAdminStorage, getDb } from "../../src/lib/firebase";
import { suspendTenant, reinstateTenant, getTenantDetail } from "../../src/admin/tenants";
import { setUserStatus, listUsers } from "../../src/admin/users";
import { configureModelProviders, createIncident, summariseIncidents } from "../../src/admin/platform";
import { getPlatformMetrics } from "../../src/admin/metrics";
import { buildBundle, requestAccountExport, runExportTask } from "../../src/privacy/export";
import { hardDeleteUser, requestAccountDeletion } from "../../src/privacy/deletion";
import { purgeOnce } from "../../src/privacy/purge";
import { setUserPreferences } from "../../src/modules/identity";

const ORG = "org-adm";
const OWNER = "owner-adm";
const MEMBER = "member-adm";
const PLATFORM = "platform-adm";
const DAY = 24 * 60 * 60 * 1000;
const db = () => getDb();

function call(data: unknown, uid: string, platformAdmin = false): CallableRequest<unknown> {
  return {
    data,
    auth: {
      uid,
      token: { sub: uid, email: `${uid}@example.com`, email_verified: true, ...(platformAdmin ? { platformAdmin: true } : {}) },
      rawToken: "test-token",
    },
    rawRequest: { header: () => undefined, ip: "127.0.0.1" },
  } as unknown as CallableRequest<unknown>;
}

async function expectFailure(promise: Promise<unknown>, code: string): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeDefined();
  const details = (caught as { details?: { code?: string } }).details;
  expect(details?.code).toBe(code);
}

async function wipe(): Promise<void> {
  const ref = db();
  for (const collection of [
    "organizations",
    "users",
    "entitlements",
    "subscriptions",
    "audit_events",
    "platform_incidents",
    "platform_config",
    "deletion_tombstones",
    "notifications",
    "documents",
    "knowledge_chunks",
    "knowledge_indexes",
    "conversations",
    "tasks",
    "agents",
    "agent_runs",
    "usage_events",
    "inference_executions",
    "payment_transactions",
    "workflow_runs",
  ]) {
    const snap = await ref.collection(collection).get();
    await Promise.all(snap.docs.map((doc) => ref.recursiveDelete(doc.ref)));
  }
}

async function seed(): Promise<void> {
  const now = new Date();
  await db().collection("organizations").doc(ORG).set({
    name: "Admin Org",
    slug: "admin-org",
    status: "active",
    ownerUid: OWNER,
    plan: "pro",
    seatLimit: 5,
    usageCounters: {},
    createdAt: now,
    updatedAt: now,
  });
  for (const [uid, roleIds, status] of [
    [OWNER, ["org.owner"], "active"],
    [MEMBER, ["org.member"], "active"],
  ] as const) {
    await db().collection("organizations").doc(ORG).collection("memberships").doc(uid).set({
      uid,
      orgId: ORG,
      roleIds,
      status,
      createdAt: now,
      updatedAt: now,
    });
    await db().collection("users").doc(uid).set({
      uid,
      email: `${uid}@example.com`,
      status: "active",
      notificationPrefs: {},
      createdAt: now,
      updatedAt: now,
    });
  }
  for (const key of ["intelligence.cloud", "agents.execute", "knowledge.storage"]) {
    await db().collection("entitlements").doc(`ent-${key}`).set({
      entitlementId: `ent-${key}`,
      key,
      scope: "org",
      orgId: ORG,
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
  }
}

beforeAll(() => {
  expect(process.env["FIRESTORE_EMULATOR_HOST"]).toBeDefined();
  expect(process.env["STORAGE_EMULATOR_HOST"]).toBeDefined();
});

beforeEach(async () => {
  await wipe();
  await seed();
});

afterAll(async () => {
  await wipe();
});

describe("tenant suspension", () => {
  it("suspends members, revokes paid keys, keeps storage, and is idempotent", async () => {
    const first = z
      .object({ status: z.string(), suspendedMembers: z.number(), revoked: z.array(z.string()) })
      .parse(await suspendTenant.run(call({ orgId: ORG, reason: "abuse review" }, PLATFORM, true)));
    expect(first.status).toBe("suspended");
    expect(first.suspendedMembers).toBe(2);
    expect(first.revoked).toEqual(expect.arrayContaining(["intelligence.cloud", "agents.execute"]));
    expect(first.revoked).not.toContain("knowledge.storage");

    const org = await db().collection("organizations").doc(ORG).get();
    expect(org.get("status")).toBe("suspended");
    const membership = await db().collection("organizations").doc(ORG).collection("memberships").doc(MEMBER).get();
    expect(membership.get("status")).toBe("suspended");
    expect(membership.get("suspendedByTenant")).toBe(true);

    const storage = await db().collection("entitlements").doc("ent-knowledge.storage").get();
    expect(storage.get("status")).toBe("active");

    // Idempotent: no members to flip the second time.
    const second = z.object({ suspendedMembers: z.number() }).parse(
      await suspendTenant.run(call({ orgId: ORG, reason: "repeat" }, PLATFORM, true)),
    );
    expect(second.suspendedMembers).toBe(0);
  });

  it("refuses a non-platform-admin", async () => {
    await expectFailure(suspendTenant.run(call({ orgId: ORG, reason: "nope" }, OWNER)), "AUTH_DENIED");
  });

  it("reinstates only the members it suspended and restores entitlements", async () => {
    await db().collection("subscriptions").doc(ORG).set({
      subscriptionId: ORG,
      orgId: ORG,
      planKey: "pro",
      status: "active",
      currentPeriodEndMs: Date.now() + 30 * DAY,
    });
    await suspendTenant.run(call({ orgId: ORG, reason: "review" }, PLATFORM, true));
    const restored = z
      .object({ status: z.string(), reinstatedMembers: z.number(), entitlementsRestored: z.number() })
      .parse(await reinstateTenant.run(call({ orgId: ORG, reason: "cleared" }, PLATFORM, true)));
    expect(restored.status).toBe("active");
    expect(restored.reinstatedMembers).toBe(2);
    expect(restored.entitlementsRestored).toBeGreaterThan(0);

    const detail = z.object({ org: z.object({ status: z.string() }), membersByRole: z.record(z.string(), z.number()) }).parse(
      await getTenantDetail.run(call({ orgId: ORG }, PLATFORM, true)),
    );
    expect(detail.org.status).toBe("active");
    expect(detail.membersByRole["org.owner"]).toBe(1);
  });
});

describe("user administration", () => {
  it("suspends a user profile (authoritative block) and lists by status", async () => {
    const result = z
      .object({ status: z.string(), tokensRevoked: z.boolean() })
      .parse(await setUserStatus.run(call({ uid: MEMBER, status: "suspended", reason: "abuse" }, PLATFORM, true)));
    expect(result.status).toBe("suspended");

    const user = await db().collection("users").doc(MEMBER).get();
    expect(user.get("status")).toBe("suspended");
    expect(user.get("statusReason")).toBe("abuse");

    const page = z
      .object({ users: z.array(z.object({ uid: z.string(), status: z.string() })) })
      .parse(await listUsers.run(call({ status: "suspended" }, PLATFORM, true)));
    expect(page.users.map((entry) => entry.uid)).toContain(MEMBER);
  });
});

describe("platform config + incidents", () => {
  it("accepts secretRef but rejects a raw key", async () => {
    const ok = z.object({ configured: z.number() }).parse(
      await configureModelProviders.run(
        call(
          { scope: "platform", providers: [{ provider: "vertex", secretRef: "AURELITH_VERTEX_SA" }] },
          PLATFORM,
          true,
        ),
      ),
    );
    expect(ok.configured).toBe(1);

    await expectFailure(
      configureModelProviders.run(
        call(
          {
            scope: "platform",
            providers: [{ provider: "openai", apiKey: "sk-live-should-not-be-here" }],
          },
          PLATFORM,
          true,
        ),
      ),
      "DOCUMENT_INVALID",
    );
  });

  it("projects a sanitised public status summary from incidents", async () => {
    await createIncident.run(
      call(
        {
          title: "Inference latency",
          severity: "major",
          affectedServices: ["intelligence"],
          message: "internal details that must not leak",
        },
        PLATFORM,
        true,
      ),
    );
    const summary = summariseIncidents(
      (
        await db()
          .collection("platform_incidents")
          .where("status", "in", ["investigating", "identified", "monitoring"])
          .get()
      ).docs.map((doc) => ({
        severity: String(doc.get("severity")),
        affectedServices: (doc.get("affectedServices") as string[]) ?? [],
      })),
    );
    expect(summary).toEqual({ status: "major", affectedServices: ["intelligence"], activeIncidents: 1 });
    // The projection carries no titles/messages by construction.
    expect(JSON.stringify(summary)).not.toContain("Inference latency");
  });
});

describe("notification preferences (settings page)", () => {
  it("deep-merges per category and forces security in-app on", async () => {
    const first = z
      .object({ notificationPrefs: z.record(z.string(), z.unknown()), securityForced: z.boolean() })
      .parse(
        await setUserPreferences.run(
          call({ notificationPrefs: { billing: { email: true, quietHours: { start: "22:00", end: "06:00" } } } }, MEMBER),
        ),
      );
    expect(first.securityForced).toBe(false);

    const second = z
      .object({ notificationPrefs: z.record(z.string(), z.unknown()), securityForced: z.boolean() })
      .parse(
        await setUserPreferences.run(
          call(
            {
              notificationPrefs: {
                agents: { inApp: true },
                security: { inApp: false, email: true },
              },
            },
            MEMBER,
          ),
        ),
      );
    // billing survived the second write (no wholesale replacement)…
    expect(second.notificationPrefs["billing"]).toMatchObject({ email: true });
    // …security cannot be silenced in-app, and the override is reported.
    expect(second.securityForced).toBe(true);
    expect((second.notificationPrefs["security"] as Record<string, unknown>)["inApp"]).toBe(true);

    const stored = await db().collection("users").doc(MEMBER).get();
    const prefs = stored.get("notificationPrefs") as Record<string, Record<string, unknown>>;
    expect(prefs["billing"]).toMatchObject({ email: true });
    expect(prefs["agents"]).toMatchObject({ inApp: true });
    expect(prefs["security"]).toMatchObject({ inApp: true, email: true });
  });

  it("rejects an unknown category or a malformed quiet-hours value", async () => {
    await expectFailure(
      setUserPreferences.run(call({ notificationPrefs: { marketing: { inApp: true } } }, MEMBER)),
      "DOCUMENT_INVALID",
    );
    await expectFailure(
      setUserPreferences.run(
        call({ notificationPrefs: { billing: { quietHours: { start: "9am", end: "5pm" } } } }, MEMBER),
      ),
      "DOCUMENT_INVALID",
    );
  });
});

describe("platform metrics", () => {
  it("returns null (not zero) where there is no data", async () => {
    const metrics = z
      .object({
        requests: z.object({ inference: z.number().nullable() }),
        tokens: z.object({ billed: z.number().nullable() }),
        latencyMs: z.object({ p50: z.number().nullable(), p95: z.number().nullable() }),
        revenue: z.object({ byChainCurrency: z.record(z.string(), z.number()).nullable() }),
      })
      .parse(await getPlatformMetrics.run(call({}, PLATFORM, true)));
    expect(metrics.requests.inference).toBeNull();
    expect(metrics.tokens.billed).toBeNull();
    expect(metrics.latencyMs.p50).toBeNull();
    expect(metrics.revenue.byChainCurrency).toBeNull();
  });
});

describe("privacy", () => {
  it("builds an account export archive and completes the task", async () => {
    const requested = z.object({ taskId: z.string() }).parse(
      await requestAccountExport.run(call({}, MEMBER)),
    );
    const result = await runExportTask({
      scope: "account",
      id: MEMBER,
      taskId: requested.taskId,
      correlationId: "corr-export",
      nowMs: Date.now(),
    });
    expect(result.status).toBe("completed");
    expect(result.bytes).toBeGreaterThan(0);

    const path = `users/${MEMBER}/exports/${requested.taskId}.zip`;
    const [exists] = await getAdminStorage().bucket("demo-aurelith.appspot.com").file(path).exists();
    expect(exists).toBe(true);

    const task = await db().collection("users").doc(MEMBER).collection("export_tasks").doc(requested.taskId).get();
    expect(task.get("status")).toBe("completed");
    expect(task.get("path")).toBe(path);
  });
  it("includes commerce and integration history without secret references", async () => {
    await db().collection("payment_intents").doc("intent-export").set({
      orgId: ORG, planId: "pro", status: "PENDING", amountMinor: 9900, currency: "USD",
    });
    await db().collection("integrations").doc("integration-export").set({
      orgId: ORG,
      provider: "webhook_out",
      status: "connected",
      secretRef: "projects/demo/secrets/private/versions/1",
      allowedHosts: ["example.com"],
      config: { url: "https://example.com/hook" },
    });
    const bundle = await buildBundle("org", ORG, Date.now());
    const payments = bundle.files.find((file) => file.name === "payment_intents.jsonl");
    const integrations = bundle.files.find((file) => file.name === "integrations.jsonl");
    expect(payments?.content).toContain("intent-export");
    expect(integrations?.content).toContain("integration-export");
    expect(integrations?.content).not.toContain("secretRef");
    expect(JSON.stringify(bundle.manifest)).not.toContain("projects/demo/secrets");
  });

  it("flags deletion on request and leaves data intact", async () => {
    const result = z.object({ status: z.string() }).parse(
      await requestAccountDeletion.run(call({}, MEMBER)),
    );
    expect(result.status).toBe("pendingDeletion");
    const user = await db().collection("users").doc(MEMBER).get();
    expect(user.get("status")).toBe("pendingDeletion");
    expect(user.get("deletionRequestedAt")).toBeDefined();
  });

  it("hard-deletes after the grace window and leaves a PII-free tombstone", async () => {
    const conversation = await db().collection("conversations").add({
      orgId: ORG,
      title: "Mine",
      createdBy: MEMBER,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await conversation.collection("messages").add({ senderId: MEMBER, contentType: "text", content: "hi" });
    await db().collection("documents").doc("shared-doc").set({
      orgId: ORG,
      uploadedBy: MEMBER,
      title: "Shared organization knowledge",
    });
    await db().collection("knowledge_chunks").doc("shared-chunk").set({
      orgId: ORG,
      documentId: "shared-doc",
      text: "retain this",
    });
    await db().collection("documents").doc("personal-doc").set({
      orgId: null,
      uploadedBy: MEMBER,
      title: "Personal knowledge",
    });
 
    const counts = await hardDeleteUser(MEMBER, Date.now());
    expect(counts["conversations"]).toBe(1);
    expect(counts["documents"]).toBe(1);
    expect(counts["documents_anonymized"]).toBe(1);
    const shared = await db().collection("documents").doc("shared-doc").get();
    expect(shared.exists).toBe(true);
    expect(shared.get("uploadedBy")).toMatch(/^deleted:/);
    expect((await db().collection("knowledge_chunks").doc("shared-chunk").get()).exists).toBe(true);
    expect((await db().collection("documents").doc("personal-doc").get()).exists).toBe(false);

    const user = await db().collection("users").doc(MEMBER).get();
    expect(user.exists).toBe(false);
    const conversations = await db().collection("conversations").where("createdBy", "==", MEMBER).get();
    expect(conversations.size).toBe(0);

    const tombstones = await db().collection("deletion_tombstones").get();
    expect(tombstones.size).toBe(1);
    const serialised = JSON.stringify(tombstones.docs[0]?.data() ?? {});
    expect(serialised).not.toContain(`${MEMBER}@example.com`);
    expect(serialised).not.toContain(MEMBER);
  });

  it("purges expired invitations but not fresh audit events", async () => {
    await db()
      .collection("organizations")
      .doc(ORG)
      .collection("invitations")
      .doc("invite-old")
      .set({
        orgId: ORG,
        email: "old@example.com",
        roleIds: ["org.member"],
        status: "pending",
        expiresAtMs: Date.now() - DAY,
      });
    await db().collection("audit_events").add({
      orgId: ORG,
      chainScope: ORG,
      seq: 1,
      action: "recent",
      actorUid: OWNER,
      actorType: "user",
      createdAt: new Date(),
    });

    const summary = await purgeOnce(Date.now(), "corr-purge");
    expect(summary.invitationsDeleted).toBe(1);
    expect(summary.auditEventsDeleted).toBe(0);

    const invites = await db()
      .collection("organizations")
      .doc(ORG)
      .collection("invitations")
      .get();
    expect(invites.size).toBe(0);
  });
});
