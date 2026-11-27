/**
 * Knowledge pipeline end-to-end against the emulators (Firestore + Storage).
 *
 * Drives the exported `ingestObject` (the body of the Storage trigger) with a
 * real object in the Storage emulator, then verifies chunks, index state,
 * retrieval and cleanup. The Functions event bus is not started; the trigger
 * wrapper is a thin delegate, so this exercises the same code path.
 *
 * Run: npm run test:integration
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { CallableRequest } from "firebase-functions/v2/https";
import { getAdminStorage, getDb } from "../../src/lib/firebase";
import { ingestObject } from "../../src/knowledge/ingest";
import { cleanupDocumentKnowledge, readIndexState } from "../../src/knowledge/store";
import { retrieveKnowledge } from "../../src/knowledge/retrieve";
import { chunkDocument, flattenPages } from "../../src/knowledge/chunk";

const PROJECT_ID = "demo-aurelith";
const BUCKET = `${PROJECT_ID}.appspot.com`;
const ORG = "org-a";
const OTHER_ORG = "org-b";
const MEMBER = "member-1";
const DOCUMENT = "doc-k1";
const COLLECTION = "col-k1";

const MARKDOWN = [
  "# Billing handbook",
  "",
  "Invoices are generated on the first day of each billing period.",
  "A failed payment pauses the subscription after three retries.",
  "",
  "## Retrieval",
  "",
  "Retrieval augmented generation combines lexical search with vector recall.",
  "Every answer must cite the chunk it came from.",
].join("\n");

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

const db = () => getDb();
const storage = () => getAdminStorage().bucket(BUCKET);

function objectPath(documentId: string, fileName: string, orgId = ORG): string {
  return `orgs/${orgId}/documents/${documentId}/${fileName}`;
}

async function upload(path: string, body: Buffer, contentType: string): Promise<void> {
  await storage().file(path).save(body, { contentType, resumable: false });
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
    "audit_events",
    "usage_events",
    "entitlements",
  ]) {
    const snap = await ref.collection(collection).get();
    await Promise.all(snap.docs.map((doc) => ref.recursiveDelete(doc.ref)));
  }
  const [files] = await storage().getFiles({ prefix: "orgs/" });
  await Promise.all(files.map((file) => file.delete().catch(() => undefined)));
}

async function seed(): Promise<void> {
  const now = new Date();
  await db().collection("organizations").doc(ORG).set({
    name: "Alpha",
    slug: "alpha",
    status: "active",
    ownerUid: MEMBER,
    usageCounters: {},
    createdAt: now,
    updatedAt: now,
  });
  await db().collection("organizations").doc(ORG).collection("memberships").doc(MEMBER).set({
    uid: MEMBER,
    orgId: ORG,
    roleIds: ["org.member"],
    status: "active",
    createdAt: now,
    updatedAt: now,
  });
  await db().collection("users").doc(MEMBER).set({
    uid: MEMBER,
    status: "active",
    plan: "pro",
    usageCounters: {},
    createdAt: now,
    updatedAt: now,
  });
  await db().collection("collections").doc(COLLECTION).set({
    collectionId: COLLECTION,
    orgId: ORG,
    name: "Handbook",
    egressPolicy: "allow-cloud",
    shares: { [`user_${MEMBER}`]: { kind: "user", access: "view", grantedAt: now } },
    createdBy: MEMBER,
    createdAt: now,
    updatedAt: now,
  });
  await db().collection("documents").doc(DOCUMENT).set({
    documentId: DOCUMENT,
    orgId: ORG,
    collectionId: COLLECTION,
    title: "Billing handbook",
    status: "uploaded",
    uploadedBy: MEMBER,
    createdAt: now,
    updatedAt: now,
  });
  // Paid capabilities used by the pipeline: storage accounting, advanced
  // extraction and semantic retrieval. Pre-existing cases exercise those paths.
  for (const key of ["knowledge.storage", "documents.advanced", "knowledge.semantic_search"]) {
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
  expect(process.env["FIRESTORE_EMULATOR_HOST"], "requires the Firestore emulator").toBeDefined();
  expect(process.env["STORAGE_EMULATOR_HOST"], "requires the Storage emulator").toBeDefined();
  // Deterministic: no network embeddings in CI, and the degradation is explicit.
  process.env["AURELITH_EMBEDDING_PROVIDER"] = "disabled";
});

beforeEach(async () => {
  await wipe();
  await seed();
});

afterAll(async () => {
  await wipe();
});

describe("ingestion", () => {
  it("parses, chunks and indexes a markdown document", async () => {
    const path = objectPath(DOCUMENT, "handbook.md");
    const body = Buffer.from(MARKDOWN, "utf8");
    await upload(path, body, "text/markdown");

    const outcome = await ingestObject({
      bucket: BUCKET,
      name: path,
      size: body.byteLength,
      contentType: "text/markdown",
    });
    expect(outcome).toMatchObject({ status: "indexed", embeddedCount: 0 });
    if (outcome.status !== "indexed") throw new Error("expected indexed");
    expect(outcome.chunkCount).toBeGreaterThan(0);

    const chunks = await db()
      .collection("knowledge_chunks")
      .where("documentId", "==", DOCUMENT)
      .orderBy("index", "asc")
      .get();
    expect(chunks.size).toBe(outcome.chunkCount);
    const first = chunks.docs[0];
    expect(first?.id).toBe(`${DOCUMENT}:0`);
    expect(first?.get("orgId")).toBe(ORG);
    expect(first?.get("collectionId")).toBe(COLLECTION);
    expect(typeof first?.get("sha256")).toBe("string");
    // No fake vectors: disabled provider means null embeddings.
    expect(first?.get("embedding")).toBeNull();

    const index = await readIndexState(DOCUMENT);
    expect(index.status).toBe("pending_embeddings");
    expect(index.chunkCount).toBe(outcome.chunkCount);

    const document = await db().collection("documents").doc(DOCUMENT).get();
    expect(document.get("status")).toBe("indexed");
    expect(document.get("chunkCount")).toBe(outcome.chunkCount);
    expect((await db().collection("usage_events").where("metric", "==", "documents.processed").get()).size).toBe(1);
  });

  it("stores offsets that address the source text", async () => {
    const path = objectPath(DOCUMENT, "handbook.md");
    await upload(path, Buffer.from(MARKDOWN, "utf8"), "text/markdown");
    await ingestObject({ bucket: BUCKET, name: path });

    const source = flattenPages([{ text: MARKDOWN }]);
    const expected = chunkDocument([{ text: MARKDOWN }], DOCUMENT);
    const chunks = await db()
      .collection("knowledge_chunks")
      .where("documentId", "==", DOCUMENT)
      .orderBy("index", "asc")
      .get();
    chunks.docs.forEach((doc, position) => {
      const expectedChunk = expected[position];
      expect(doc.get("charStart")).toBe(expectedChunk?.charStart);
      expect(doc.get("charEnd")).toBe(expectedChunk?.charEnd);
      expect(source.slice(doc.get("charStart"), doc.get("charEnd"))).toBe(doc.get("text"));
    });
  });

  it("is idempotent on re-run (same chunk ids, no duplicates)", async () => {
    const path = objectPath(DOCUMENT, "handbook.md");
    const body = Buffer.from(MARKDOWN, "utf8");
    await upload(path, body, "text/markdown");

    const first = await ingestObject({ bucket: BUCKET, name: path });
    const second = await ingestObject({ bucket: BUCKET, name: path });
    expect(first.status).toBe("indexed");
    expect(second.status).toBe("indexed");

    const chunks = await db().collection("knowledge_chunks").where("documentId", "==", DOCUMENT).get();
    if (first.status !== "indexed" || second.status !== "indexed") throw new Error("not indexed");
    expect(chunks.size).toBe(first.chunkCount);
    expect(second.chunkCount).toBe(first.chunkCount);
    const ids = chunks.docs.map((doc) => doc.id).sort();
    expect(ids).toEqual(Array.from({ length: first.chunkCount }, (_, i) => `${DOCUMENT}:${i}`).sort());
  });

  it("rejects an unsupported type and marks the document failed", async () => {
    const path = objectPath("doc-zip", "archive.zip");
    await db().collection("documents").doc("doc-zip").set({
      documentId: "doc-zip",
      orgId: ORG,
      status: "uploaded",
      uploadedBy: MEMBER,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await upload(path, Buffer.from("PK\u0003\u0004binary", "latin1"), "application/zip");

    const outcome = await ingestObject({ bucket: BUCKET, name: path });
    expect(outcome).toMatchObject({ status: "failed" });

    const document = await db().collection("documents").doc("doc-zip").get();
    expect(document.get("status")).toBe("failed");
    expect(document.get("failureCode")).toBe("DOCUMENT_INVALID");

    const index = await readIndexState("doc-zip");
    expect(index.status).toBe("failed");
  });

  it("refuses a document whose tenant does not match the object path", async () => {
    const path = objectPath(DOCUMENT, "handbook.md", OTHER_ORG);
    await upload(path, Buffer.from(MARKDOWN, "utf8"), "text/markdown");

    const outcome = await ingestObject({ bucket: BUCKET, name: path });
    expect(outcome).toEqual({ status: "skipped", reason: "org_mismatch" });
    const chunks = await db().collection("knowledge_chunks").where("documentId", "==", DOCUMENT).get();
    expect(chunks.size).toBe(0);
  });

  it("reconciles an object finalized before metadata without losing ingestion", async () => {
    const path = objectPath("doc-early", "early.md");
    const body = Buffer.from("# Early upload\n\nMetadata arrived after finalize.", "utf8");
    await upload(path, body, "text/markdown");
    const first = await ingestObject({ bucket: BUCKET, name: path, size: body.byteLength, contentType: "text/markdown" });
    expect(first).toEqual({ status: "skipped", reason: "upload_pending_metadata" });
    const pending = await db().collection("documents").doc("doc-early").get();
    expect(pending.get("failureCode")).toBe("UPLOAD_PENDING_METADATA");
    await db().collection("documents").doc("doc-early").set({
      documentId: "doc-early", orgId: ORG, collectionId: COLLECTION, fileName: "early.md",
      mimeType: "text/markdown", sizeBytes: body.byteLength, status: "uploaded", uploadedBy: MEMBER,
    }, { merge: true });
    const retried = await ingestObject({ bucket: BUCKET, name: path, size: body.byteLength, contentType: "text/markdown" });
    expect(retried.status).toBe("indexed");
    expect((await db().collection("documents").doc("doc-early").get()).get("failureCode")).toBeNull();
  });

  it("skips objects outside the knowledge prefix", async () => {
    const outcome = await ingestObject({ bucket: BUCKET, name: `users/${MEMBER}/avatars/a.png` });
    expect(outcome).toEqual({ status: "skipped", reason: "not_a_knowledge_object" });
  });
});

describe("retrieval", () => {
  async function ingestHandbook(): Promise<void> {
    const path = objectPath(DOCUMENT, "handbook.md");
    await upload(path, Buffer.from(MARKDOWN, "utf8"), "text/markdown");
    await ingestObject({ bucket: BUCKET, name: path });
  }

  const responseSchema = z.object({
    mode: z.enum(["lexical", "semantic"]),
    degraded: z.boolean(),
    reason: z.string().optional(),
    candidateCount: z.number(),
    egress: z.enum(["local-only", "allow-cloud"]),
    egressUnresolved: z.boolean(),
    egressReason: z.string().optional(),
    unresolvedCollectionIds: z.array(z.string()),
    results: z.array(
      z.object({
        chunkId: z.string(),
        documentId: z.string(),
        collectionId: z.string().optional(),
        egress: z.enum(["local-only", "allow-cloud"]).optional(),
        text: z.string(),
        score: z.number(),
        charStart: z.number(),
        charEnd: z.number(),
        page: z.number().optional(),
        headingPath: z.array(z.string()).optional(),
      }),
    ),
    citations: z.array(
      z.object({
        documentId: z.string(),
        chunkId: z.string(),
        charStart: z.number(),
        charEnd: z.number(),
        page: z.number().optional(),
      }),
    ),
  });

  it("returns the matching chunk with a citation (lexical)", async () => {
    await ingestHandbook();
    const response = responseSchema.parse(
      await retrieveKnowledge.run(
        call({ orgId: ORG, query: "billing period invoices", mode: "lexical", k: 3 }, MEMBER),
      ),
    );

    expect(response.mode).toBe("lexical");
    expect(response.degraded).toBe(false);
    expect(response.results.length).toBeGreaterThan(0);
    const top = response.results[0];
    expect(top?.documentId).toBe(DOCUMENT);
    expect(top?.text.toLowerCase()).toContain("invoice");
    expect(response.citations[0]?.chunkId).toBe(top?.chunkId);
    expect(response.citations[0]?.charStart).toBe(top?.charStart);
    expect((await db().collection("usage_events").where("metric", "==", "knowledge.retrievals").get()).size).toBe(1);
  });

  it("degrades explicitly under auto when embeddings are unavailable", async () => {
    await ingestHandbook();
    const response = responseSchema.parse(
      await retrieveKnowledge.run(call({ orgId: ORG, query: "vector recall" }, MEMBER)),
    );
    expect(response).toMatchObject({
      mode: "lexical",
      degraded: true,
      reason: "embeddings_unavailable",
    });
  });

  it("refuses explicit semantic instead of silently downgrading", async () => {
    await ingestHandbook();
    let caught: unknown;
    try {
      await retrieveKnowledge.run(
        call({ orgId: ORG, query: "vector recall", mode: "semantic" }, MEMBER),
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeDefined();
    const details = (caught as { details?: { code?: string } }).details;
    expect(details?.code).toBe("MODEL_UNAVAILABLE");
  });

  it("gates explicit semantic on the entitlement while lexical stays available", async () => {
    await db().collection("entitlements").doc("ent-knowledge.semantic_search").delete();
    await ingestHandbook();

    const lexical = responseSchema.parse(
      await retrieveKnowledge.run(call({ orgId: ORG, query: "billing invoices", mode: "lexical" }, MEMBER)),
    );
    expect(lexical.results.length).toBeGreaterThan(0);

    let semantic: unknown;
    try {
      await retrieveKnowledge.run(call({ orgId: ORG, query: "billing invoices", mode: "semantic" }, MEMBER));
    } catch (error) {
      semantic = error;
    }
    expect((semantic as { details?: { code?: string } }).details?.code).toBe("ENTITLEMENT_DENIED");
  });

  it("scopes retrieval to the caller's org", async () => {
    await ingestHandbook();
    let caught: unknown;
    try {
      await retrieveKnowledge.run(call({ orgId: OTHER_ORG, query: "billing" }, MEMBER));
    } catch (error) {
      caught = error;
    }
    expect((caught as { details?: { code?: string } }).details?.code).toBe("AUTH_DENIED");
  });

  it("denies retrieval to an active member without a collection or document grant", async () => {
    await db().collection("organizations").doc(ORG).collection("memberships").doc("unshared").set({
      uid: "unshared", orgId: ORG, roleIds: ["org.member"], status: "active",
    });
    await ingestHandbook();
    let caught: unknown;
    try {
      await retrieveKnowledge.run(call({ orgId: ORG, query: "billing invoices", mode: "lexical" }, "unshared"));
    } catch (error) { caught = error; }
    expect((caught as { details?: { code?: string } }).details?.code).toBe("AUTH_DENIED");
  });

  it("keeps v1 history while retrieval returns only active v2 chunks", async () => {
    await ingestHandbook();
    const path = objectPath(DOCUMENT, "handbook-v2.md");
    await upload(path, Buffer.from("# Version two\n\nUnique second revision content.", "utf8"), "text/markdown");
    await ingestObject({ bucket: BUCKET, name: path, contentType: "text/markdown" });
    const chunks = await db().collection("knowledge_chunks").where("documentId", "==", DOCUMENT).get();
    expect(chunks.docs.some((doc) => doc.id === `${DOCUMENT}:0` && doc.get("version") === 1)).toBe(true);
    expect(chunks.docs.some((doc) => doc.id === `${DOCUMENT}:v2:0` && doc.get("version") === 2)).toBe(true);
    const response = responseSchema.parse(await retrieveKnowledge.run(call({ orgId: ORG, query: "Unique second revision", mode: "lexical" }, MEMBER)));
    expect(response.results[0]?.chunkId).toBe(`${DOCUMENT}:v2:0`);
    expect((await db().collection("documents").doc(DOCUMENT).get()).get("currentVersion")).toBe(2);
  });

  it("narrows to a document set", async () => {
    await ingestHandbook();
    const response = responseSchema.parse(
      await retrieveKnowledge.run(
        call({ orgId: ORG, query: "retrieval", documentIds: [DOCUMENT] }, MEMBER),
      ),
    );
    expect(response.candidateCount).toBeGreaterThan(0);
    expect(response.results.every((result) => result.documentId === DOCUMENT)).toBe(true);
  });

  it("tags every chunk with its collection and policy and aggregates allow-cloud", async () => {
    await ingestHandbook();
    const response = responseSchema.parse(
      await retrieveKnowledge.run(call({ orgId: ORG, query: "billing period invoices" }, MEMBER)),
    );
    expect(response.egress).toBe("allow-cloud");
    expect(response.egressUnresolved).toBe(false);
    expect(response.egressReason).toBeUndefined();
    expect(response.unresolvedCollectionIds).toEqual([]);
    expect(response.results.length).toBeGreaterThan(0);
    for (const result of response.results) {
      expect(result.collectionId).toBe(COLLECTION);
      expect(result.egress).toBe("allow-cloud");
      // No new payload beyond the policy tags: no embeddings, hashes or storage keys.
      expect(result).not.toHaveProperty("embedding");
      expect(result).not.toHaveProperty("sha256");
      expect(result).not.toHaveProperty("objectPath");
    }
  });

  it("aggregates to local-only when any contributing collection is local-only", async () => {
    const localCollection = "col-local";
    await db().collection("collections").doc(localCollection).set({
      collectionId: localCollection,
      orgId: ORG,
      name: "Local contracts",
      egressPolicy: "local-only",
      createdBy: MEMBER,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const localDocument = "doc-k2";
    await db().collection("documents").doc(localDocument).set({
      documentId: localDocument,
      orgId: ORG,
      collectionId: localCollection,
      title: "Local contract",
      status: "uploaded",
      uploadedBy: MEMBER,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const localMarkdown = [
      "# Local contract",
      "",
      "Retrieval results must carry the collection egress policy.",
      "Local-only collections may never reach a cloud model.",
    ].join("\n");
    const localPath = objectPath(localDocument, "local.md");
    await upload(localPath, Buffer.from(localMarkdown, "utf8"), "text/markdown");
    await ingestObject({ bucket: BUCKET, name: localPath });
    await ingestHandbook();

    const response = responseSchema.parse(
      await retrieveKnowledge.run(call({ orgId: ORG, query: "retrieval egress policy", k: 10 }, MEMBER)),
    );
    const byDocument = new Map(
      response.results.map((result) => [result.documentId, result] as const),
    );
    expect(byDocument.get(DOCUMENT)?.egress).toBe("allow-cloud");
    expect(byDocument.get(localDocument)?.egress).toBe("local-only");
    expect(response.egress).toBe("local-only");
    expect(response.egressUnresolved).toBe(false);
  });

  it("treats a missing collection document as unresolved and never cloud", async () => {
    await db().collection("knowledge_chunks").doc("chunk-orphan").set({
      documentId: DOCUMENT,
      orgId: ORG,
      collectionId: "col-missing",
      index: 0,
      text: "orphan retrieval chunk awaiting its collection",
      charStart: 0,
      charEnd: 46,
      headingPath: [],
    });
    const response = responseSchema.parse(
      await retrieveKnowledge.run(call({ orgId: ORG, query: "orphan retrieval", mode: "lexical" }, MEMBER)),
    );
    expect(response.results).toHaveLength(1);
    expect(response.results[0]?.collectionId).toBe("col-missing");
    expect(response.results[0]?.egress).toBeUndefined();
    expect(response.egress).toBe("local-only");
    expect(response.egressUnresolved).toBe(true);
    expect(response.egressReason).toBe("collection_egress_unresolved");
    expect(response.unresolvedCollectionIds).toEqual(["col-missing"]);
  });

  it("treats an unknown collection policy as unresolved", async () => {
    await db().collection("collections").doc(COLLECTION).update({ egressPolicy: "private-restricted" });
    await ingestHandbook();
    const response = responseSchema.parse(
      await retrieveKnowledge.run(call({ orgId: ORG, query: "billing period", mode: "lexical" }, MEMBER)),
    );
    expect(response.egress).toBe("local-only");
    expect(response.egressUnresolved).toBe(true);
    expect(response.unresolvedCollectionIds).toEqual([COLLECTION]);
  });

  it("treats a chunk without a collectionId as unresolved", async () => {
    await db().collection("knowledge_chunks").doc("chunk-nocollection").set({
      documentId: DOCUMENT,
      orgId: ORG,
      index: 0,
      text: "quarantined paragraph with no collection reference",
      charStart: 0,
      charEnd: 50,
      headingPath: [],
    });
    const response = responseSchema.parse(
      await retrieveKnowledge.run(call({ orgId: ORG, query: "quarantined paragraph", mode: "lexical" }, MEMBER)),
    );
    expect(response.results[0]?.collectionId).toBeUndefined();
    expect(response.results[0]?.egress).toBeUndefined();
    expect(response.egress).toBe("local-only");
    expect(response.egressUnresolved).toBe(true);
    expect(response.egressReason).toBe("collection_egress_unresolved");
    expect(response.unresolvedCollectionIds).toEqual([]);
  });
});

describe("cleanup", () => {
  it("removes chunks and the index, and is idempotent", async () => {
    const path = objectPath(DOCUMENT, "handbook.md");
    await upload(path, Buffer.from(MARKDOWN, "utf8"), "text/markdown");
    await ingestObject({ bucket: BUCKET, name: path });

    const first = await cleanupDocumentKnowledge({
      documentId: DOCUMENT,
      orgId: ORG,
      nowMs: Date.now(),
      correlationId: "corr-cleanup-1",
    });
    expect(first.deletedChunks).toBeGreaterThan(0);

    const chunks = await db().collection("knowledge_chunks").where("documentId", "==", DOCUMENT).get();
    expect(chunks.size).toBe(0);
    const indexSnap = await db().collection("knowledge_indexes").doc(DOCUMENT).get();
    expect(indexSnap.exists).toBe(false);

    const second = await cleanupDocumentKnowledge({
      documentId: DOCUMENT,
      orgId: ORG,
      nowMs: Date.now(),
      correlationId: "corr-cleanup-2",
    });
    expect(second.deletedChunks).toBe(0);
  });
});
