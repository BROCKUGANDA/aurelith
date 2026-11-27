import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { getDb } from "../../src/lib/firebase";
import { setConfigForTests } from "../../src/config";
import { createPaymentIntent } from "../../src/payments";

const remoteConfig = vi.hoisted(() => ({ getServerTemplate: vi.fn(), getBoolean: vi.fn() }));
vi.mock("firebase-admin/remote-config", () => ({
  getRemoteConfig: () => ({ getServerTemplate: remoteConfig.getServerTemplate }),
}));

const ORG = "org-payment-freeze";
const ADMIN = "admin-payment-freeze";
const EVM_CHAIN_ID = 8453;
const SOLANA_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";

function call(data: unknown): CallableRequest<unknown> {
  return {
    data,
    auth: {
      uid: ADMIN,
      token: { sub: ADMIN, email: `${ADMIN}@example.com`, email_verified: true },
      rawToken: "test-token",
    },
    rawRequest: { header: () => undefined, ip: "127.0.0.1" },
  } as unknown as CallableRequest<unknown>;
}

async function failureOf(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (error) {
    return error;
  }
  throw new Error("expected payment intent creation to fail");
}

function deniedCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("details" in error)) return undefined;
  const details = error.details;
  if (typeof details !== "object" || details === null || !("code" in details)) return undefined;
  return typeof details.code === "string" ? details.code : undefined;
}

async function wipe(): Promise<void> {
  const db = getDb();
  for (const collection of ["organizations", "payment_intents", "audit_events", "rate_limits"]) {
    const snap = await db.collection(collection).get();
    await Promise.all(snap.docs.map((doc) => db.recursiveDelete(doc.ref)));
  }
}

async function seedOrg(): Promise<void> {
  const now = new Date();
  const db = getDb();
  await db.collection("organizations").doc(ORG).set({
    orgId: ORG,
    name: "Payment freeze org",
    slug: "payment-freeze-org",
    status: "active",
    ownerUid: ADMIN,
    plan: "enterprise",
    usageCounters: {},
    createdAt: now,
    updatedAt: now,
  });
  await db.collection("organizations").doc(ORG).collection("memberships").doc(ADMIN).set({
    uid: ADMIN,
    orgId: ORG,
    roleIds: ["org.admin"],
    status: "active",
    createdAt: now,
    updatedAt: now,
  });
}

beforeAll(() => {
  expect(process.env["FIRESTORE_EMULATOR_HOST"], "requires the Firestore emulator").toBeDefined();
  setConfigForTests({
    projectId: "demo-aurelith",
    environment: "local",
    region: "us-central1",
    enforceAppCheck: false,
    entitlementCacheTtlSeconds: 30,
    evmChains: [{
      chainId: EVM_CHAIN_ID,
      rpcUrl: "https://evm.invalid",
      recipient: `0x${"1".repeat(40)}`,
      confirmations: 1,
      tokens: {},
      native: { symbol: "ETH", decimals: 18 },
    }],
    solanaChains: [{
      genesisHash: SOLANA_GENESIS,
      rpcUrl: "https://solana.invalid",
      recipient: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
      commitment: "confirmed",
      native: { symbol: "SOL", decimals: 9 },
      tokens: {},
    }],
    fiat: { provider: "stripe" },
    inviteSigningSecret: "integration-suite-secret-32-chars-min",
    allowedOrigins: [],
  });
});

beforeEach(async () => {
  vi.clearAllMocks();
  remoteConfig.getBoolean.mockReturnValue(false);
  remoteConfig.getServerTemplate.mockResolvedValue({
    evaluate: () => ({ getBoolean: remoteConfig.getBoolean }),
  });
  await wipe();
  await seedOrg();
});

afterAll(async () => {
  await wipe();
});

describe("payments_accept_new server enforcement", () => {
  const base = { orgId: ORG, planId: "starter", amountMinor: 2900, currency: "USD" } as const;

  it.each([
    { network: "fiat", ...base },
    { network: "evm", ...base, chainId: EVM_CHAIN_ID, asset: "NATIVE" },
    { network: "solana", ...base, genesisHash: SOLANA_GENESIS, asset: "NATIVE" },
  ])("rejects a frozen $network intent before writing it", async (payload) => {
    const error = await failureOf(() => createPaymentIntent.run(call(payload)));
    expect(deniedCode(error)).toBe("PAYMENT_REJECTED");
    expect((await getDb().collection("payment_intents").get()).size).toBe(0);
  });

  it("fails closed when the server template is unavailable", async () => {
    remoteConfig.getServerTemplate.mockRejectedValue(new Error("remote config unavailable"));
    const error = await failureOf(() => createPaymentIntent.run(call({ network: "fiat", ...base })));
    expect(deniedCode(error)).toBe("PAYMENT_REJECTED");
    expect((await getDb().collection("payment_intents").get()).size).toBe(0);
  });
});
