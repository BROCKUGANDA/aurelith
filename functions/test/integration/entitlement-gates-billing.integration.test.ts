/**
 * Entitlement gates for paid capabilities, against the Firestore + Storage
 * emulators: `payments.crypto`, `documents.advanced`, `knowledge.storage` and
 * `integrations.connect`.
 *
 * Each gate is asserted in both directions — denied without the key, allowed
 * with it — plus the degradation contract for `documents.advanced`: a missing
 * key never fails a document that has an honest text-only reading.
 *
 * Run: npm run test:integration
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import ExcelJS from "exceljs";
import { z } from "zod";
import type { CallableRequest } from "firebase-functions/v2/https";
import { getAdminStorage, getDb } from "../../src/lib/firebase";
import { setConfigForTests } from "../../src/config";
import { createPaymentIntent } from "../../src/payments";
import { beginIntegrationConnect } from "../../src/integrations/callables";
import { ingestObject } from "../../src/knowledge/ingest";
import { readIndexState } from "../../src/knowledge/store";

const remoteConfig = vi.hoisted(() => ({ getServerTemplate: vi.fn() }));
vi.mock("firebase-admin/remote-config", () => ({
  getRemoteConfig: () => ({ getServerTemplate: remoteConfig.getServerTemplate }),
}));

const PROJECT_ID = "demo-aurelith";
const BUCKET = `${PROJECT_ID}.appspot.com`;
const ORG = "org-gate";
const ADMIN = "admin-gate";
const EVM_CHAIN_ID = 8453;
const SOLANA_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const SOLANA_RECIPIENT = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const MB = 1024 * 1024;

const db = () => getDb();
const storage = () => getAdminStorage().bucket(BUCKET);

function call(data: unknown, uid: string): CallableRequest<unknown> {
  return {
    data,
    auth: {
      uid,
      token: { sub: uid, email: `${uid}@example.com`, email_verified: true },
      rawToken: "test-token",
    },
    rawRequest: { header: () => undefined, ip: "127.0.0.1" },
  } as unknown as CallableRequest<unknown>;
}

/** Taxonomy code as it reaches the client: `error.details.code`. */
function deniedCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("details" in error)) return undefined;
  const details = error.details;
  if (typeof details !== "object" || details === null || !("code" in details)) return undefined;
  const code = details.code;
  return typeof code === "string" ? code : undefined;
}

async function failureOf(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (error) {
    return error;
  }
  throw new Error("expected the operation to fail");
}

async function wipe(): Promise<void> {
  const ref = db();
  for (const collection of [
    "organizations",
    "users",
    "documents",
    "collections",
    "knowledge_chunks",
    "knowledge_indexes",
    "entitlements",
    "payment_intents",
    "payment_transactions",
    "integrations",
    "integration_states",
    "audit_events",
    "usage_events",
    "rate_limits",
    "notifications",
  ]) {
    const snap = await ref.collection(collection).get();
    await Promise.all(snap.docs.map((doc) => ref.recursiveDelete(doc.ref)));
  }
  const [files] = await storage().getFiles({ prefix: "orgs/" });
  await Promise.all(files.map((file) => file.delete().catch(() => undefined)));
}

async function seedOrg(): Promise<void> {
  const now = new Date();
  await db().collection("organizations").doc(ORG).set({
    orgId: ORG,
    name: "Gate org",
    slug: "gate-org",
    status: "active",
    ownerUid: ADMIN,
    plan: "enterprise",
    usageCounters: {},
    createdAt: now,
    updatedAt: now,
  });
  await db().collection("organizations").doc(ORG).collection("memberships").doc(ADMIN).set({
    uid: ADMIN,
    orgId: ORG,
    roleIds: ["org.admin"],
    status: "active",
    createdAt: now,
    updatedAt: now,
  });
}

async function grant(key: string, quotaRemaining?: number): Promise<void> {
  const id = `ent-gate-${key.replace(/\./g, "-")}`;
  await db().collection("entitlements").doc(id).set({
    entitlementId: id,
    key,
    scope: "org",
    orgId: ORG,
    status: "active",
    ...(quotaRemaining === undefined ? {} : { quotaRemaining }),
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

async function upload(path: string, body: Buffer, contentType: string): Promise<void> {
  await storage().file(path).save(body, { contentType, resumable: false });
}

function objectPath(documentId: string, fileName: string): string {
  return `orgs/${ORG}/documents/${documentId}/${fileName}`;
}

async function seedDocument(documentId: string): Promise<void> {
  const now = new Date();
  await db().collection("documents").doc(documentId).set({
    documentId,
    orgId: ORG,
    title: documentId,
    status: "uploaded",
    uploadedBy: ADMIN,
    createdAt: now,
    updatedAt: now,
  });
}

async function xlsxBody(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Invoices");
  sheet.addRow(["name", "amount"]);
  sheet.addRow(["invoice-1", 42]);
  const written = await workbook.xlsx.writeBuffer();
  return Buffer.from(written as ArrayBuffer);
}

function orgStorageBytes(): Promise<number> {
  return db()
    .collection("organizations")
    .doc(ORG)
    .get()
    .then((snap) => {
      const value: unknown = snap.get("knowledgeStorageBytes");
      return typeof value === "number" ? value : 0;
    });
}

beforeAll(() => {
  expect(process.env["FIRESTORE_EMULATOR_HOST"], "requires the Firestore emulator").toBeDefined();
  expect(process.env["STORAGE_EMULATOR_HOST"], "requires the Storage emulator").toBeDefined();
  // Deterministic: no network embeddings; chunks keep `embedding: null`.
  process.env["AURELITH_EMBEDDING_PROVIDER"] = "disabled";
  setConfigForTests({
    projectId: PROJECT_ID,
    environment: "local",
    region: "us-central1",
    enforceAppCheck: false,
    entitlementCacheTtlSeconds: 30,
    evmChains: [
      {
        chainId: EVM_CHAIN_ID,
        rpcUrl: "https://evm.invalid",
        recipient: `0x${"1".repeat(40)}`,
        confirmations: 1,
        tokens: {},
        native: { symbol: "ETH", decimals: 18 },
      },
    ],
    solanaChains: [
      {
        genesisHash: SOLANA_GENESIS,
        rpcUrl: "https://solana.invalid",
        recipient: SOLANA_RECIPIENT,
        commitment: "confirmed",
        native: { symbol: "SOL", decimals: 9 },
        tokens: {},
      },
    ],
    fiat: { provider: "stripe" },
    inviteSigningSecret: "integration-suite-secret-32-chars-min",
    allowedOrigins: [],
  });
});

beforeEach(async () => {
  vi.clearAllMocks();
  remoteConfig.getServerTemplate.mockResolvedValue({
    evaluate: () => ({ getBoolean: () => true }),
  });
  await wipe();
  await seedOrg();
});

afterAll(async () => {
  await wipe();
});

describe("payments.crypto", () => {
  const evmIntent = {
    network: "evm",
    orgId: ORG,
    planId: "starter",
    amountMinor: 2900,
    currency: "USD",
    chainId: EVM_CHAIN_ID,
    asset: "NATIVE",
  } as const;
  const solanaIntent = {
    network: "solana",
    orgId: ORG,
    planId: "starter",
    amountMinor: 2900,
    currency: "USD",
    genesisHash: SOLANA_GENESIS,
    asset: "NATIVE",
  } as const;

  it("denies an EVM intent without payments.crypto and writes no intent", async () => {
    const error = await failureOf(() => createPaymentIntent.run(call(evmIntent, ADMIN)));
    expect(deniedCode(error)).toBe("ENTITLEMENT_DENIED");

    const intents = await db().collection("payment_intents").get();
    expect(intents.size).toBe(0);
  });

  it("denies a Solana intent without payments.crypto", async () => {
    const error = await failureOf(() => createPaymentIntent.run(call(solanaIntent, ADMIN)));
    expect(deniedCode(error)).toBe("ENTITLEMENT_DENIED");
    const intents = await db().collection("payment_intents").get();
    expect(intents.size).toBe(0);
  });

  it("allows an EVM intent when payments.crypto is active", async () => {
    await grant("payments.crypto");
    const result = await createPaymentIntent.run(call(evmIntent, ADMIN));
    expect(result).toMatchObject({
      status: "PENDING",
      network: "evm",
      chainId: EVM_CHAIN_ID,
      asset: "ETH",
    });
    const intents = await db().collection("payment_intents").get();
    expect(intents.size).toBe(1);
  });

  it("keeps fiat intents working without payments.crypto", async () => {
    const result = await createPaymentIntent.run(
      call(
        {
          network: "fiat",
          orgId: ORG,
          planId: "starter",
          amountMinor: 2900,
          currency: "USD",
        },
        ADMIN,
      ),
    );
    expect(result).toMatchObject({ status: "PENDING", network: "fiat", chainId: null });
  });
});

describe("documents.advanced", () => {
  it("skips XLSX extraction and marks the document when the key is absent", async () => {
    const documentId = "doc-gate-xlsx-denied";
    await seedDocument(documentId);
    const path = objectPath(documentId, "report.xlsx");
    const body = await xlsxBody();
    await upload(path, body, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");

    const outcome = await ingestObject({ bucket: BUCKET, name: path, size: body.byteLength });
    expect(outcome).toMatchObject({
      status: "skipped",
      reason: "advanced_extraction_entitlement_required",
      entitlementDenied: "documents.advanced",
    });

    const document = await db().collection("documents").doc(documentId).get();
    expect(document.get("status")).toBe("entitlement_limited");
    expect(document.get("entitlementDenied")).toBe("documents.advanced");
    // Not failed: nothing was thrown and the platform will not retry forever.
    expect(document.get("failureCode")).toBeNull();

    const chunks = await db()
      .collection("knowledge_chunks")
      .where("documentId", "==", documentId)
      .get();
    expect(chunks.size).toBe(0);
    expect((await readIndexState(documentId)).status).toBeUndefined();
  });

  it("extracts XLSX when documents.advanced is active", async () => {
    await grant("documents.advanced");
    await grant("knowledge.storage");
    const documentId = "doc-gate-xlsx-allowed";
    await seedDocument(documentId);
    const path = objectPath(documentId, "report.xlsx");
    const body = await xlsxBody();
    await upload(path, body, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");

    const outcome = await ingestObject({ bucket: BUCKET, name: path, size: body.byteLength });
    expect(outcome.status).toBe("indexed");
    expect(outcome.entitlementDenied).toBeUndefined();

    const chunks = await db()
      .collection("knowledge_chunks")
      .where("documentId", "==", documentId)
      .get();
    expect(chunks.size).toBeGreaterThan(0);
    expect(chunks.docs[0]?.get("text")).toContain("invoice-1");
  });

  it("ingests CSV as text and records the denial instead of failing", async () => {
    await grant("knowledge.storage");
    const documentId = "doc-gate-csv";
    await seedDocument(documentId);
    const path = objectPath(documentId, "rows.csv");
    const body = Buffer.from("name,amount\ninvoice-1,42\n", "utf8");
    await upload(path, body, "text/csv");

    const outcome = await ingestObject({ bucket: BUCKET, name: path, size: body.byteLength });
    expect(outcome).toMatchObject({
      status: "indexed",
      entitlementDenied: "documents.advanced",
    });

    const chunks = await db()
      .collection("knowledge_chunks")
      .where("documentId", "==", documentId)
      .get();
    expect(chunks.size).toBeGreaterThan(0);
    expect(chunks.docs[0]?.get("text")).toContain("invoice-1,42");

    const document = await db().collection("documents").doc(documentId).get();
    expect(document.get("status")).toBe("indexed");
    expect(document.get("entitlementDenied")).toBe("documents.advanced");
  });

  it("keeps plain text ingestion working without the key", async () => {
    await grant("knowledge.storage");
    const documentId = "doc-gate-txt";
    await seedDocument(documentId);
    const path = objectPath(documentId, "notes.md");
    const body = Buffer.from("# Notes\n\nBilling periods start monthly.\n", "utf8");
    await upload(path, body, "text/markdown");

    const outcome = await ingestObject({ bucket: BUCKET, name: path, size: body.byteLength });
    expect(outcome).toMatchObject({ status: "indexed" });
    expect(outcome.entitlementDenied).toBeUndefined();
  });
});

describe("knowledge.storage", () => {
  it("refuses a new ingestion without the key", async () => {
    await grant("documents.advanced");
    const documentId = "doc-gate-storage-denied";
    await seedDocument(documentId);
    const path = objectPath(documentId, "notes.md");
    const body = Buffer.from("# Notes\n\nSome knowledge.\n", "utf8");
    await upload(path, body, "text/markdown");

    const outcome = await ingestObject({ bucket: BUCKET, name: path, size: body.byteLength });
    expect(outcome).toMatchObject({ status: "failed", reason: "ENTITLEMENT_DENIED" });

    const document = await db().collection("documents").doc(documentId).get();
    expect(document.get("status")).toBe("failed");
    expect(document.get("failureCode")).toBe("ENTITLEMENT_DENIED");

    const chunks = await db()
      .collection("knowledge_chunks")
      .where("documentId", "==", documentId)
      .get();
    expect(chunks.size).toBe(0);
  });

  it("indexes and books the source bytes when the key is active", async () => {
    await grant("knowledge.storage");
    const documentId = "doc-gate-storage-allowed";
    await seedDocument(documentId);
    const path = objectPath(documentId, "notes.md");
    const body = Buffer.from("# Notes\n\nSome knowledge.\n", "utf8");
    await upload(path, body, "text/markdown");

    const outcome = await ingestObject({ bucket: BUCKET, name: path, size: body.byteLength });
    expect(outcome.status).toBe("indexed");
    expect(await orgStorageBytes()).toBe(body.byteLength);
  });

  it("refuses a document that would cross the megabyte ceiling", async () => {
    // `quotaRemaining` is megabytes of indexed source bytes for the whole org.
    await grant("knowledge.storage", 1);
    const documentId = "doc-gate-quota";
    await seedDocument(documentId);
    const path = objectPath(documentId, "big.md");
    const body = Buffer.from("knowledge ".repeat(Math.ceil((1.2 * MB) / 10)), "utf8");
    expect(body.byteLength).toBeGreaterThan(MB);
    await upload(path, body, "text/markdown");

    const outcome = await ingestObject({ bucket: BUCKET, name: path, size: body.byteLength });
    expect(outcome).toMatchObject({ status: "failed", reason: "ENTITLEMENT_DENIED" });

    const document = await db().collection("documents").doc(documentId).get();
    expect(document.get("failureCode")).toBe("ENTITLEMENT_DENIED");
    // Nothing was booked against a document that was never indexed.
    expect(await orgStorageBytes()).toBe(0);
    const chunks = await db()
      .collection("knowledge_chunks")
      .where("documentId", "==", documentId)
      .get();
    expect(chunks.size).toBe(0);
  });
});

describe("integrations.connect", () => {
  const beginPayload = {
    orgId: ORG,
    providerId: "http",
    redirectUri: "https://app.example.com/integrations/callback",
  };

  it("denies beginIntegrationConnect without the key", async () => {
    const error = await failureOf(() => beginIntegrationConnect.run(call(beginPayload, ADMIN)));
    expect(deniedCode(error)).toBe("ENTITLEMENT_DENIED");

    const states = await db().collection("integration_states").get();
    expect(states.size).toBe(0);
  });

  it("allows beginIntegrationConnect when the key is active", async () => {
    await grant("integrations.connect");
    const result = z
      .object({ state: z.string(), mode: z.enum(["secret", "oauth"]), authorizeUrl: z.string().nullable() })
      .parse(await beginIntegrationConnect.run(call(beginPayload, ADMIN)));
    expect(result.mode).toBe("secret");
    expect(result.authorizeUrl).toBeNull();

    const states = await db().collection("integration_states").get();
    expect(states.size).toBe(1);
  });
});
