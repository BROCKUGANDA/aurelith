import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "../../src/lib/firebase";
import { createEmbeddingProvider } from "../../src/knowledge/embed";
import { createReranker } from "../../src/knowledge/rerank";
import { searchKnowledge } from "../../src/knowledge/retrieve";
import type { Caller } from "../../src/lib/authz";

vi.mock("../../src/lib/firebase", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/lib/firebase")>(),
  getDb: vi.fn(),
}));
vi.mock("../../src/knowledge/embed", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/knowledge/embed")>(),
  configuredEmbeddingProviderId: vi.fn(() => "vertex"),
  createEmbeddingProvider: vi.fn(),
}));
vi.mock("../../src/knowledge/rerank", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/knowledge/rerank")>(),
  createReranker: vi.fn(),
}));
vi.mock("../../src/lib/authz", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/lib/authz")>(),
  requireOrgEntitlement: vi.fn(async () => undefined),
}));
vi.mock("../../src/lib/authz-firestore", () => ({
  createFirestoreAuthzSource: () => ({ getEntitlementsForOrg: async () => [] }),
}));

const caller: Caller = {
  uid: "u1", emailVerified: true, platformAdmin: false, mfa: false,
  memberships: new Map([["org", { orgId: "org", uid: "u1", roleIds: ["org.member"], status: "active" }]]),
  roles: new Map(), permissions: new Map(),
};

function snap(id: string, data: Record<string, unknown>, exists = true) {
  return { id, exists, data: () => data, get: (key: string) => data[key] };
}

function installDb(policy: unknown): void {
  const chunk = snap("chunk-1", {
    orgId: "org", documentId: "doc-1", collectionId: "col-1", version: 1,
    text: "confidential local-only passage", charStart: 0, charEnd: 33, index: 0, embedding: [1, 0],
  });
  const document = snap("doc-1", { orgId: "org", uploadedBy: "u1", currentVersion: 1 });
  const collection = snap("col-1", { orgId: "org", egressPolicy: policy });
  const query = {
    where: () => query,
    limit: () => query,
    get: async () => ({ size: 1, docs: [chunk] }),
  };
  vi.mocked(getDb).mockReturnValue({
    collection: (name: string) => name === "knowledge_chunks" ? query : { doc: (id: string) => ({ name, id }) },
    getAll: async (...refs: Array<{ name: string; id: string }>) => refs.map((ref) =>
      ref.name === "documents" ? document : collection),
  } as never);
}

describe("retrieval cloud egress ordering", () => {
  const embedBatch = vi.fn(async () => [[1, 0]]);
  const rerank = vi.fn(async (_query: string, candidates: readonly { id: string; text: string }[]) => candidates.map(() => 1));

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(createEmbeddingProvider).mockReturnValue({ id: "vertex", dimensions: 2, embedBatch });
    vi.mocked(createReranker).mockReturnValue({ id: "vertex", configured: true, rerank });
  });

  it.each(["local-only", undefined, "unknown-policy"])(
    "does not call cloud embedding or reranking for egress %s",
    async (policy) => {
      installDb(policy);
      const result = await searchKnowledge({ orgId: "org", query: "confidential", k: 1, mode: "semantic", caller }, 1);
      expect(embedBatch).not.toHaveBeenCalled();
      expect(rerank).not.toHaveBeenCalled();
      expect(result.rerank).toBe("disabled");
      expect(result.egress).toBe("local-only");
      expect(result.results[0]?.text).toBe("confidential local-only passage");
    },
  );
});
