import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { getDb } from "../../src/lib/firebase";
import {
  getOrganizationPolicy,
  publishOrganizationPolicy,
  writeOrganizationPolicy,
  type OrganizationPolicy,
} from "../../src/modules/policies";
import { beginInferenceExecution } from "../../src/modules/inference";

const ORG = "policy-org";
const ADMIN = "policy-admin";
const MEMBER = "policy-member";
function call(data: unknown, uid: string, mfa = false): CallableRequest<unknown> {
  return {
    data,
    auth: {
      uid,
      token: {
        sub: uid,
        email_verified: true,
        ...(mfa ? { firebase: { sign_in_second_factor: "totp" }, auth_time: Math.floor(Date.now() / 1000) } : {}),
      },
      rawToken: "test",
    },
    rawRequest: { header: () => undefined, ip: "127.0.0.1" },
  } as unknown as CallableRequest<unknown>;
 }
function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
}
function code(error: unknown): unknown {
  return field(field(error, "details"), "code");
}
async function refusal(promise: Promise<unknown>, expected: string): Promise<void> {
  let caught: unknown;
  try { await promise; } catch (error) { caught = error; }
  expect(code(caught)).toBe(expected);
}
function policy(overrides: Partial<OrganizationPolicy> = {}): OrganizationPolicy {
  return { schemaVersion: 1, enabled: true, allowedModes: ["local"], allowedProviders: ["local"], allowedModels: ["local:*"], dataResidency: "local", retentionDays: 30, ...overrides };
}
async function publish(value: OrganizationPolicy, expectedVersion: number): Promise<number> {
  await writeOrganizationPolicy.run(call({ orgId: ORG, expectedVersion, policy: value }, ADMIN));
  const result = await publishOrganizationPolicy.run(call({ orgId: ORG, expectedVersion: expectedVersion + 1 }, ADMIN));
  return field(result, "version") as number;
}
async function counters(): Promise<Record<string, number>> {
  const snap = await getDb().collection("organizations").doc(ORG).get();
  const periods = snap.get("usageCounters") as Record<string, Record<string, number>> | undefined;
  return periods?.[new Date().toISOString().slice(0, 7)] ?? {};
}
async function seed(): Promise<void> {
  const db = getDb();
  const now = new Date();
  await db.collection("organizations").doc(ORG).set({ orgId: ORG, name: "Policy org", status: "active", ownerUid: ADMIN, usageCounters: {}, createdAt: now, updatedAt: now });
  for (const [uid, roleIds] of [[ADMIN, ["org.admin"]], [MEMBER, ["org.member"]]] as const) {
    await db.collection("users").doc(uid).set({ uid, status: "active", usageCounters: {}, createdAt: now, updatedAt: now });
    await db.collection("organizations").doc(ORG).collection("memberships").doc(uid).set({ uid, orgId: ORG, roleIds, status: "active", createdAt: now, updatedAt: now });
  }
  for (const [id, key] of [["local", "intelligence.local"], ["cloud", "intelligence.cloud"]] as const) {
    await db.collection("entitlements").doc(`policy-${id}`).set({ entitlementId: `policy-${id}`, key, scope: "org", orgId: ORG, status: "active", quotaRemaining: 100_000, createdAt: now, updatedAt: now });
  }
}
async function wipe(): Promise<void> {
  const db = getDb();
  for (const name of ["organizations", "users", "entitlements", "inference_executions", "usage_events", "audit_events"]) {
    const snap = await db.collection(name).get();
    await Promise.all(snap.docs.map((entry) => db.recursiveDelete(entry.ref)));
  }
}
beforeAll(() => expect(process.env["FIRESTORE_EMULATOR_HOST"]).toBeDefined());
beforeEach(async () => { await wipe(); await seed(); });
afterAll(wipe);

describe("policy administration and inference enforcement", () => {
  it("refuses member writes and reads without changing policy", async () => {
    await refusal(writeOrganizationPolicy.run(call({ orgId: ORG, expectedVersion: 0, policy: policy() }, MEMBER)), "AUTH_DENIED");
    await refusal(getOrganizationPolicy.run(call({ orgId: ORG }, MEMBER)), "AUTH_DENIED");
    expect((await getDb().collection("organizations").doc(ORG).collection("policy").get()).empty).toBe(true);
  });

  it("detects stale writes and publishes only after an optimistic write", async () => {
    const first = await writeOrganizationPolicy.run(call({ orgId: ORG, expectedVersion: 0, policy: policy() }, ADMIN));
    expect(field(first, "version")).toBe(1);
    await refusal(writeOrganizationPolicy.run(call({ orgId: ORG, expectedVersion: 0, policy: policy() }, ADMIN)), "SYNC_CONFLICT");
    await refusal(publishOrganizationPolicy.run(call({ orgId: ORG, expectedVersion: 0 }, ADMIN)), "SYNC_CONFLICT");
    const published = await publishOrganizationPolicy.run(call({ orgId: ORG, expectedVersion: 1 }, ADMIN));
    expect(field(published, "publishedVersion")).toBe(2);
    const audit = await getDb().collection("audit_events").where("chainScope", "==", ORG).get();
    expect(audit.docs.map((entry) => entry.get("action")).sort()).toEqual(["organization.policy.published", "organization.policy.written"]);
  });
  it("enforces published organization MFA before org-scoped callables", async () => {
    await publish(policy({ requireMfa: true }), 0);
    await refusal(
      beginInferenceExecution.run(call({ orgId: ORG, mode: "local", modelId: "llama" }, MEMBER)),
      "AUTH_DENIED",
    );
    const allowed = await beginInferenceExecution.run(call(
      { orgId: ORG, mode: "local", modelId: "llama" },
      MEMBER,
      true,
    ));
    expect(field(allowed, "allowed")).toBe(true);
  });

  it("rejects invalid providers before execution creation or usage reservation", async () => {
    await refusal(beginInferenceExecution.run(call({ orgId: ORG, mode: "local", provider: "invented", modelId: "m", estimatedTokens: 10 }, MEMBER)), "DOCUMENT_INVALID");
    expect((await getDb().collection("inference_executions").get()).empty).toBe(true);
    expect(await counters()).toEqual({});
  });

  it("enforces local-only and cloud-only policies before any execution or reservation", async () => {
    await publish(policy(), 0);
    await refusal(beginInferenceExecution.run(call({ orgId: ORG, mode: "cloud", modelId: "m", estimatedTokens: 10 }, MEMBER)), "AUTH_DENIED");
    expect((await getDb().collection("inference_executions").get()).empty).toBe(true);
    expect(await counters()).toEqual({});
    const version = await publish(policy({ allowedModes: ["cloud"], allowedProviders: ["firebase-ai-logic"], allowedModels: ["firebase-ai-logic:*"], dataResidency: "us", retentionDays: 365 }), 2);
    const result = await beginInferenceExecution.run(call({ orgId: ORG, mode: "cloud", modelId: "gemini", estimatedTokens: 10 }, MEMBER));
    expect(field(result, "allowed")).toBe(true);
    const execution = await getDb().collection("inference_executions").doc(field(result, "executionId") as string).get();
    expect(execution.get("policyVersion")).toBe(version);
    expect(execution.get("retentionDays")).toBe(365);
  });

  it("enforces model, provider, and residency allowlists with no side effects", async () => {
    await publish(policy({ allowedModes: ["local", "cloud"], allowedProviders: ["local", "firebase-ai-logic"], allowedModels: ["approved"], dataResidency: "us", retentionDays: 7 }), 0);
    await refusal(beginInferenceExecution.run(call({ orgId: ORG, mode: "local", modelId: "other", estimatedTokens: 10 }, MEMBER)), "AUTH_DENIED");
    await refusal(beginInferenceExecution.run(call({ orgId: ORG, mode: "local", modelId: "approved", estimatedTokens: 10 }, MEMBER)), "AUTH_DENIED");
    expect((await getDb().collection("inference_executions").get()).empty).toBe(true);
    expect(await counters()).toEqual({});
  });

  it("fails closed when no policy is published", async () => {
    await refusal(beginInferenceExecution.run(call({ orgId: ORG, mode: "local", modelId: "m" }, MEMBER)), "AUTH_DENIED");
    expect((await getDb().collection("inference_executions").get()).empty).toBe(true);
    expect(await counters()).toEqual({});
  });
});
