import { describe, expect, it } from "vitest";
import { AurelithError } from "@/lib/domain/errors";
import type { CollectionEgressPolicy, RetrievalResponse } from "@/lib/data/schemas";
import { CapabilityRegistry } from "@/lib/inference/capabilities";
import {
  EGRESS_UNRESOLVED_REASON,
  resolveRetrievalEgress,
  type EgressPolicySources,
} from "@/lib/inference/egress";
import {
  ExecutionRecorder,
  type BeginExecutionRequest,
  type CompleteExecutionRequest,
  type ExecutionTransport,
} from "@/lib/inference/execution-recording";
import { HybridInferenceClient } from "@/lib/inference/hybrid-client";
import type {
  Availability,
  InferenceAdapter,
  InferenceOutput,
  InferenceRequest,
  TokenHandler,
} from "@/lib/inference/types";

const ORG = "11111111-1111-4111-8111-111111111111";
const CONVERSATION = "22222222-2222-4222-8222-222222222222";

interface ChunkSeed {
  readonly chunkId: string;
  readonly documentId: string;
  readonly collectionId?: string;
  readonly egress?: CollectionEgressPolicy;
}

function retrievalResponse(chunks: readonly ChunkSeed[]): RetrievalResponse {
  return {
    mode: "lexical",
    degraded: false,
    candidateCount: chunks.length,
    embeddedCount: 0,
    retrievedAtMs: 1,
    results: chunks.map((chunk, index) => ({
      chunkId: chunk.chunkId,
      documentId: chunk.documentId,
      text: `chunk ${index}`,
      score: 1 - index * 0.1,
      charStart: 0,
      charEnd: 5,
      ...(chunk.collectionId === undefined ? {} : { collectionId: chunk.collectionId }),
      ...(chunk.egress === undefined ? {} : { egress: chunk.egress }),
    })),
    citations: chunks.map((chunk) => ({
      documentId: chunk.documentId,
      chunkId: chunk.chunkId,
      charStart: 0,
      charEnd: 5,
    })),
  };
}

function fakeSources(seed: {
  readonly documents?: Readonly<Record<string, string>>;
  readonly policies?: Readonly<Record<string, CollectionEgressPolicy>>;
}): { reader: EgressPolicySources; documentReads: string[]; policyReads: string[] } {
  const documentReads: string[] = [];
  const policyReads: string[] = [];
  return {
    documentReads,
    policyReads,
    reader: {
      collectionIdForDocument: async (_orgId, documentId) => {
        documentReads.push(documentId);
        return seed.documents?.[documentId] ?? null;
      },
      egressPolicyForCollection: async (_orgId, collectionId) => {
        policyReads.push(collectionId);
        return seed.policies?.[collectionId] ?? null;
      },
    },
  };
}

describe("retrieval egress resolution", () => {
  it("annotates every chunk and reports the most restrictive contributing policy", async () => {
    const fake = fakeSources({
      documents: { doc_a: "col_local", doc_b: "col_cloud" },
      policies: { col_local: "local-only", col_cloud: "allow-cloud" },
    });

    const outcome = await resolveRetrievalEgress(
      {
        orgId: ORG,
        response: retrievalResponse([
          { chunkId: "c1", documentId: "doc_a" },
          { chunkId: "c2", documentId: "doc_b" },
        ]),
      },
      fake.reader,
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.value.egress).toBe("local-only");
    expect(outcome.value.results.map((result) => result.egress)).toEqual([
      "local-only",
      "allow-cloud",
    ]);
    expect(outcome.value.results.map((result) => result.collectionId)).toEqual([
      "col_local",
      "col_cloud",
    ]);
    expect(fake.documentReads.sort()).toEqual(["doc_a", "doc_b"]);
    expect(fake.policyReads.sort()).toEqual(["col_cloud", "col_local"]);
  });

  it("allows cloud when every contributing collection allows it", async () => {
    const fake = fakeSources({
      documents: { doc_a: "col_cloud" },
      policies: { col_cloud: "allow-cloud" },
    });

    const outcome = await resolveRetrievalEgress(
      { orgId: ORG, response: retrievalResponse([{ chunkId: "c1", documentId: "doc_a" }]) },
      fake.reader,
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.value.egress).toBe("allow-cloud");
    expect(outcome.value.results[0]?.egress).toBe("allow-cloud");
  });

  it("refuses when a chunk's collection cannot be established", async () => {
    const fake = fakeSources({ documents: {}, policies: {} });

    const outcome = await resolveRetrievalEgress(
      { orgId: ORG, response: retrievalResponse([{ chunkId: "c1", documentId: "doc_missing" }]) },
      fake.reader,
    );

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.error.code).toBe("AUTH_DENIED");
    expect(outcome.error.context["reason"]).toBe(EGRESS_UNRESOLVED_REASON);
    expect(outcome.error.context["stage"]).toBe("collection_id");
  });

  it("refuses when a contributing collection has no stored policy", async () => {
    const fake = fakeSources({ documents: { doc_a: "col_1" }, policies: {} });

    const outcome = await resolveRetrievalEgress(
      { orgId: ORG, response: retrievalResponse([{ chunkId: "c1", documentId: "doc_a" }]) },
      fake.reader,
    );

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.error.code).toBe("AUTH_DENIED");
    expect(outcome.error.context["stage"]).toBe("egress_policy");
    expect(outcome.error.context["collectionId"]).toBe("col_1");
  });

  it("never upgrades a chunk the server tagged local-only", async () => {
    const fake = fakeSources({
      documents: { doc_a: "col_cloud" },
      policies: { col_cloud: "allow-cloud" },
    });

    const outcome = await resolveRetrievalEgress(
      {
        orgId: ORG,
        response: retrievalResponse([{ chunkId: "c1", documentId: "doc_a", egress: "local-only" }]),
      },
      fake.reader,
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.value.egress).toBe("local-only");
    expect(outcome.value.results[0]?.egress).toBe("local-only");
  });

  it("accepts a wire collectionId that matches the document's stored collection", async () => {
    const fake = fakeSources({
      documents: { doc_a: "col_cloud" },
      policies: { col_cloud: "allow-cloud" },
    });

    const outcome = await resolveRetrievalEgress(
      {
        orgId: ORG,
        response: retrievalResponse([
          { chunkId: "c1", documentId: "doc_a", collectionId: "col_cloud" },
        ]),
      },
      fake.reader,
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.value.results[0]?.collectionId).toBe("col_cloud");
    expect(fake.documentReads).toEqual(["doc_a"]);
    expect(fake.policyReads).toEqual(["col_cloud"]);
  });

  it("refuses a wire collectionId that disagrees with the document", async () => {
    const fake = fakeSources({
      documents: { doc_a: "col_local" },
      policies: { col_local: "local-only", col_cloud: "allow-cloud" },
    });

    const outcome = await resolveRetrievalEgress(
      {
        orgId: ORG,
        response: retrievalResponse([
          { chunkId: "c1", documentId: "doc_a", collectionId: "col_cloud" },
        ]),
      },
      fake.reader,
    );

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.error.code).toBe("AUTH_DENIED");
    expect(outcome.error.context["stage"]).toBe("collection_mismatch");
  });

  it("refuses when the policy read itself fails", async () => {
    const reader: EgressPolicySources = {
      collectionIdForDocument: async () => {
        throw new AurelithError("NETWORK_UNAVAILABLE");
      },
      egressPolicyForCollection: async () => "allow-cloud",
    };

    const outcome = await resolveRetrievalEgress(
      { orgId: ORG, response: retrievalResponse([{ chunkId: "c1", documentId: "doc_a" }]) },
      reader,
    );

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.error.code).toBe("AUTH_DENIED");
    expect(outcome.error.context["stage"]).toBe("read");
  });
});

function output(source: "local" | "cloud"): InferenceOutput {
  return {
    text: "answer",
    resolvedSource: source,
    model: "gemini-2.5-flash",
    latencyMs: 1,
    tokenUsage: null,
    finishReason: "stop",
    provenance: {
      provider: source === "local" ? "on-device-language-model" : "firebase-ai-logic",
      modelId: "m",
      sdkVersion: null,
    },
  };
}

function fakeAdapter(source: "local" | "cloud") {
  const calls: string[] = [];
  const adapter: InferenceAdapter = {
    source,
    supportsStreaming: true,
    checkAvailability: (): Availability => ({
      available: true,
      source,
      reason: "test",
      code: null,
    }),
    generate: async () => {
      calls.push(`generate:${source}`);
      return output(source);
    },
    generateStream: async (_request: InferenceRequest, onToken: TokenHandler) => {
      calls.push(`stream:${source}`);
      onToken("partial");
      return output(source);
    },
  };
  return { adapter, calls };
}

function fakeRecorder(denyWith?: AurelithError) {
  const begins: BeginExecutionRequest[] = [];
  const completes: CompleteExecutionRequest[] = [];
  const transport: ExecutionTransport = {
    begin: async (request) => {
      begins.push(request);
      if (denyWith !== undefined) throw denyWith;
      return { executionId: "exec_1", allowed: true, remaining: 100 };
    },
    complete: async (request) => {
      completes.push(request);
      return {
        executionId: request.executionId,
        status: request.status,
        tokensRecorded: 0,
      };
    },
  };
  return { recorder: new ExecutionRecorder(transport), begins, completes };
}

function capabilities(availability: "available" | "unavailable"): CapabilityRegistry {
  return new CapabilityRegistry({
    global:
      availability === "available"
        ? {
            LanguageModel: {
              availability: async () => "available" as const,
              create: async () => {
                throw new Error("not used by these tests");
              },
            },
            WebAssembly: { instantiate: () => ({}) },
          }
        : { WebAssembly: { instantiate: () => ({}) } },
    navigator: undefined,
    storage: null,
    now: () => new Date(0),
  });
}

function buildClient(options: {
  readonly device: "available" | "unavailable";
  readonly denyBegin?: AurelithError;
}) {
  const local = fakeAdapter("local");
  const cloud = fakeAdapter("cloud");
  const recorder = fakeRecorder(options.denyBegin);
  const client = new HybridInferenceClient({
    local: local.adapter,
    cloud: cloud.adapter,
    recorder: recorder.recorder,
    capabilities: capabilities(options.device),
  });
  return { client, local, cloud, ...recorder };
}

describe("knowledge Ask egress and metering gate", () => {
  it("pins a local-only answer to the on-device model even when the mode asks for cloud", async () => {
    const built = buildClient({ device: "available" });
    const tokens: string[] = [];

    const result = await built.client.generateStream(
      {
        prompt: "grounded context",
        model: "gemini-2.5-flash",
        mode: "cloud",
        egress: "local-only",
        recording: { orgId: ORG },
      },
      (delta) => tokens.push(delta),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.output.resolvedSource).toBe("local");
    expect(result.value.decision.policy).toBe("local-only");
    expect(built.local.calls).toEqual(["stream:local"]);
    expect(built.cloud.calls).toEqual([]);
    expect(tokens).toEqual(["partial"]);
    expect(built.begins[0]).toMatchObject({ orgId: ORG, mode: "local" });
  });

  it("ignores an explicit cloud or prefer-cloud policy when the content is local-only", async () => {
    const built = buildClient({ device: "available" });

    const result = await built.client.generateStream(
      {
        prompt: "grounded context",
        model: "gemini-2.5-flash",
        mode: "hybrid",
        policy: "prefer-cloud",
        egress: "local-only",
        recording: { orgId: ORG },
      },
      () => {},
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.decision.policy).toBe("local-only");
    expect(result.value.ladder).toEqual(["local"]);
    expect(built.local.calls).toEqual(["stream:local"]);
    expect(built.cloud.calls).toEqual([]);
  });

  it("refuses local-only content when the device cannot run the model, never falling back to cloud", async () => {
    const built = buildClient({ device: "unavailable" });
    const tokens: string[] = [];

    const result = await built.client.generateStream(
      {
        prompt: "grounded context",
        model: "gemini-2.5-flash",
        mode: "hybrid",
        egress: "local-only",
        recording: { orgId: ORG },
      },
      (delta) => tokens.push(delta),
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("LOCAL_MODEL_NOT_READY");
    expect(result.error.context["reason"]).toBe("collection_egress_local_only");
    expect(result.error.context["egress"]).toBe("local-only");
    expect(result.error.context["policy"]).toBe("local-only");
    expect(tokens).toEqual([]);
    expect(built.local.calls).toEqual([]);
    expect(built.cloud.calls).toEqual([]);
    expect(built.begins).toEqual([]);
  });

  it("routes cloud-allowed content to the cloud model when the device has none", async () => {
    const built = buildClient({ device: "unavailable" });

    const result = await built.client.generateStream(
      {
        prompt: "grounded context",
        model: "gemini-2.5-flash",
        mode: "hybrid",
        egress: "allow-cloud",
        recording: { orgId: ORG },
      },
      () => {},
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.output.resolvedSource).toBe("cloud");
    expect(built.cloud.calls).toEqual(["stream:cloud"]);
    expect(built.local.calls).toEqual([]);
  });

  it("stops before any token when the server gate denies the run", async () => {
    const built = buildClient({
      device: "available",
      denyBegin: new AurelithError("INFERENCE_QUOTA_EXCEEDED", {
        context: { reason: "quota_exhausted" },
      }),
    });
    const tokens: string[] = [];

    const result = await built.client.generateStream(
      {
        prompt: "grounded context",
        model: "gemini-2.5-flash",
        mode: "hybrid",
        egress: "allow-cloud",
        recording: { orgId: ORG },
      },
      (delta) => tokens.push(delta),
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("INFERENCE_QUOTA_EXCEEDED");
    expect(tokens).toEqual([]);
    expect(built.local.calls).toEqual([]);
    expect(built.cloud.calls).toEqual([]);
    expect(built.begins).toHaveLength(1);
    expect(built.completes).toEqual([]);
  });

  it("sends the org and conversation ids to the metering gate before streaming", async () => {
    const built = buildClient({ device: "available" });

    const result = await built.client.generateStream(
      {
        prompt: "grounded context",
        model: "gemini-2.5-flash",
        mode: "hybrid",
        egress: "allow-cloud",
        conversationId: CONVERSATION,
        recording: { orgId: ORG, projectId: "proj_1" },
      },
      () => {},
    );

    expect(result.ok).toBe(true);
    expect(built.begins[0]).toMatchObject({
      orgId: ORG,
      projectId: "proj_1",
      conversationId: CONVERSATION,
      // The on-device target actually runs; metering must not demand cloud
      // entitlement/quota for a local execution just because cloud was an option.
      mode: "local",
      modelId: "gemini-2.5-flash",
      estimatedTokens: 4,
    });
    expect(built.completes).toHaveLength(1);
    expect(built.completes[0]).toMatchObject({ executionId: "exec_1", status: "succeeded" });
  });
});
