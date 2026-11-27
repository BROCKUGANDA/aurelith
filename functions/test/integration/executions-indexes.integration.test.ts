/**
 * Execution/document index contract.
 *
 * Proves two things without touching apps/web:
 *   1. `firestore.indexes.json` ships exactly the composite indexes the browser
 *      needs for server-side filtering + `startedAtMs`/`createdAt` ordering.
 *   2. Those exact query shapes (orgId + attribute + orderBy) return the right
 *      documents against the emulator, and the web repositories read the same
 *      fields (source-shape assertions only).
 *
 * The emulator auto-indexes, so this does not provision anything; the static
 * assertion is what guarantees the deployed definitions exist.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "../../src/lib/firebase";

const ORG = "org-idx";
const OTHER_ORG = "org-idx-other";

const db = () => getDb();

const INDEXES_PATH = resolve(__dirname, "../../../firestore.indexes.json");
const EXECUTIONS_SOURCE = resolve(__dirname, "../../../apps/web/src/lib/data/repositories/executions.ts");
const KNOWLEDGE_SOURCE = resolve(__dirname, "../../../apps/web/src/lib/data/repositories/knowledge.ts");
const EXECUTION_SCHEMA_SOURCE = resolve(__dirname, "../../../apps/web/src/lib/executions/schema.ts");

const EXPECTED = [
  ["inference_executions", [["orgId", "ASCENDING"], ["status", "ASCENDING"], ["startedAtMs", "DESCENDING"]]],
  ["inference_executions", [["orgId", "ASCENDING"], ["mode", "ASCENDING"], ["startedAtMs", "DESCENDING"]]],
  ["inference_executions", [["orgId", "ASCENDING"], ["provider", "ASCENDING"], ["startedAtMs", "DESCENDING"]]],
  ["documents", [["orgId", "ASCENDING"], ["kind", "ASCENDING"], ["createdAt", "DESCENDING"]]],
  ["documents", [["orgId", "ASCENDING"], ["status", "ASCENDING"], ["createdAt", "DESCENDING"]]],
] as const;

interface IndexFile {
  readonly indexes: readonly {
    readonly collectionGroup: string;
    readonly queryScope: string;
    readonly fields: readonly { readonly fieldPath: string; readonly order?: string }[];
  }[];
}

/** `[collectionGroup, fields]` → true for a plain (non-array) composite. */
function hasIndex(file: IndexFile, expected: (typeof EXPECTED)[number]): boolean {
  const [collectionGroup, fields] = expected;
  return file.indexes.some((index) => {
    if (index.collectionGroup !== collectionGroup || index.queryScope !== "COLLECTION") return false;
    if (index.fields.length !== fields.length) return false;
    return fields.every(
      (field, position) =>
        index.fields[position]?.fieldPath === field[0] && index.fields[position]?.order === field[1],
    );
  });
}

async function wipe(): Promise<void> {
  for (const name of ["inference_executions", "documents"]) {
    const snap = await db().collection(name).get();
    await Promise.all(snap.docs.map((doc) => db().recursiveDelete(doc.ref)));
  }
}

async function seedExecutions(): Promise<void> {
  const rows: Array<[string, Record<string, unknown>]> = [
    ["e-old", { orgId: ORG, status: "succeeded", mode: "local", provider: "local", startedAtMs: 1_000 }],
    ["e-new", { orgId: ORG, status: "succeeded", mode: "cloud", provider: "firebase-ai-logic", startedAtMs: 3_000 }],
    ["e-failed", { orgId: ORG, status: "failed", mode: "local", provider: "local", startedAtMs: 2_000 }],
    ["e-other", { orgId: OTHER_ORG, status: "succeeded", mode: "local", provider: "local", startedAtMs: 9_000 }],
  ];
  for (const [id, row] of rows) {
    await db().collection("inference_executions").doc(id).set({
      executionId: id,
      uid: "user-idx",
      ...row,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  }
}

async function seedDocuments(): Promise<void> {
  const rows: Array<[string, Record<string, unknown>]> = [
    ["d-plan-old", { orgId: ORG, kind: "plan", status: "indexed", createdAt: new Date(1_000) }],
    ["d-plan-new", { orgId: ORG, kind: "plan", status: "processing", createdAt: new Date(3_000) }],
    ["d-tool", { orgId: ORG, kind: "tool", status: "indexed", createdAt: new Date(2_000) }],
    ["d-other", { orgId: OTHER_ORG, kind: "plan", status: "indexed", createdAt: new Date(9_000) }],
  ];
  for (const [id, row] of rows) {
    await db().collection("documents").doc(id).set({
      documentId: id,
      title: id,
      ...row,
      updatedAt: new Date(),
    });
  }
}

beforeEach(async () => {
  await wipe();
  await seedExecutions();
  await seedDocuments();
});

afterAll(async () => {
  await wipe();
});

describe("firestore.indexes.json", () => {
  it("declares the five composite indexes with these exact field orders", () => {
    const file = JSON.parse(readFileSync(INDEXES_PATH, "utf8")) as IndexFile;
    for (const expected of EXPECTED) {
      expect(hasIndex(file, expected), JSON.stringify(expected)).toBe(true);
    }
    expect(file.indexes.length).toBeGreaterThanOrEqual(EXPECTED.length);
  });
});

describe("execution queries (org admin surface)", () => {
  it("serves orgId + status ordered by startedAtMs desc", async () => {
    const snapshot = await db()
      .collection("inference_executions")
      .where("orgId", "==", ORG)
      .where("status", "==", "succeeded")
      .orderBy("startedAtMs", "desc")
      .get();
    expect(snapshot.docs.map((doc) => doc.id)).toEqual(["e-new", "e-old"]);
  });

  it("serves orgId + mode ordered by startedAtMs desc", async () => {
    const snapshot = await db()
      .collection("inference_executions")
      .where("orgId", "==", ORG)
      .where("mode", "==", "local")
      .orderBy("startedAtMs", "desc")
      .get();
    expect(snapshot.docs.map((doc) => doc.id)).toEqual(["e-failed", "e-old"]);
  });

  it("serves orgId + provider ordered by startedAtMs desc", async () => {
    const snapshot = await db()
      .collection("inference_executions")
      .where("orgId", "==", ORG)
      .where("provider", "==", "firebase-ai-logic")
      .orderBy("startedAtMs", "desc")
      .get();
    expect(snapshot.docs.map((doc) => doc.id)).toEqual(["e-new"]);
  });
});

describe("document queries (knowledge surface)", () => {
  it("serves orgId + kind ordered by createdAt desc", async () => {
    const snapshot = await db()
      .collection("documents")
      .where("orgId", "==", ORG)
      .where("kind", "==", "plan")
      .orderBy("createdAt", "desc")
      .get();
    expect(snapshot.docs.map((doc) => doc.id)).toEqual(["d-plan-new", "d-plan-old"]);
  });

  it("serves orgId + status ordered by createdAt desc", async () => {
    const snapshot = await db()
      .collection("documents")
      .where("orgId", "==", ORG)
      .where("status", "==", "indexed")
      .orderBy("createdAt", "desc")
      .get();
    expect(snapshot.docs.map((doc) => doc.id)).toEqual(["d-tool", "d-plan-old"]);
  });
});

describe("web query shapes the indexes must serve", () => {
  it("executions repository filters on orgId and orders by startedAtMs desc", () => {
    const source = readFileSync(EXECUTIONS_SOURCE, "utf8");
    expect(source).toContain('where("orgId", "=="');
    expect(source).toContain('orderBy("startedAtMs", "desc")');
  });

  it("execution schema defines the attribute filters the indexes order", () => {
    const schema = readFileSync(EXECUTION_SCHEMA_SOURCE, "utf8");
    for (const token of ['mode: z.enum', 'provider: z.enum', 'status: z.enum', '"firebase-ai-logic"', '"hybrid"']) {
      expect(schema, token).toContain(token);
    }
  });

  it("documents repository reads the documents collection and sorts by createdAt", () => {
    const source = readFileSync(KNOWLEDGE_SOURCE, "utf8");
    expect(source).toContain('const DOCUMENTS = "documents"');
    expect(source).toContain("createdAt");
    expect(source).toContain('where("collectionId", "=="');
  });
});
