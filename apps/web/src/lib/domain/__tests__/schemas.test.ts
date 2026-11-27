import { describe, expect, it } from "vitest";
import {
  conversationSchema,
  createAgentInputSchema,
  createWorkflowInputSchema,
  messageSchema,
  paymentSettlementSchema,
  paymentIntentSchema,
  paymentTransactionSchema,
  tokenUsageSchema,
} from "@/lib/domain/schemas";

const NOW = "2026-11-26T10:00:00.000Z";
const ORG = "11111111-1111-4111-8111-111111111111";
const USER = "firebase-uid-abc123";
const ID = "22222222-2222-4222-8222-222222222222";

describe("conversation and message schemas", () => {
  it("accepts a complete conversation", () => {
    const parsed = conversationSchema.parse({
      id: ID,
      organizationId: ORG,
      projectId: null,
      title: "Ledger review",
      model: "gemini-2.5-flash",
      executionMode: "hybrid",
      createdBy: USER,
      messageCount: 0,
      archived: false,
      pinned: false,
      tags: [],
      createdAt: NOW,
      updatedAt: NOW,
    });

    expect(parsed.executionMode).toBe("hybrid");
    expect(parsed.messageCount).toBe(0);
  });

  it("rejects a non-UUID conversation id", () => {
    const result = conversationSchema.safeParse({
      id: "not-a-uuid",
      organizationId: ORG,
      title: "x",
      model: "m",
      executionMode: "hybrid",
      createdBy: USER,
      createdAt: NOW,
      updatedAt: NOW,
    });
    expect(result.success).toBe(false);
  });

  it("rejects an unknown execution mode", () => {
    const result = conversationSchema.safeParse({
      id: ID,
      organizationId: ORG,
      title: "x",
      model: "m",
      executionMode: "quantum",
      createdBy: USER,
      createdAt: NOW,
      updatedAt: NOW,
    });
    expect(result.success).toBe(false);
  });

  it("enforces message length limits", () => {
    const base = {
      id: ID,
      conversationId: ID,
      organizationId: ORG,
      role: "user" as const,
      status: "complete" as const,
      metadata: {},
      createdAt: NOW,
    };

    expect(messageSchema.safeParse({ ...base, content: "" }).success).toBe(false);
    expect(messageSchema.safeParse({ ...base, content: "hello" }).success).toBe(true);
  });

  it("requires non-negative token counts", () => {
    expect(
      tokenUsageSchema.safeParse({ promptTokens: -1, completionTokens: 1, totalTokens: 0 }).success,
    ).toBe(false);
  });
});

describe("agent and workflow inputs", () => {
  it("rejects an agent without a system prompt", () => {
    const result = createAgentInputSchema.safeParse({
      name: "Reconciler",
      role: "Analyst",
      model: "gemini-2.5-flash",
      executionMode: "hybrid",
      capabilities: [],
      systemPrompt: "",
    });
    expect(result.success).toBe(false);
  });

  it("accepts a valid agent input and applies defaults", () => {
    const parsed = createAgentInputSchema.parse({
      name: "Reconciler",
      role: "Analyst",
      model: "gemini-2.5-flash",
      executionMode: "cloud",
      systemPrompt: "Compare the ledger to the bank feed and report deltas.",
    });
    expect(parsed.capabilities).toEqual([]);
    expect(parsed.description).toBe("");
  });

  it("requires at least one workflow step", () => {
    const result = createWorkflowInputSchema.safeParse({
      name: "Triage",
      trigger: "manual",
      steps: [],
    });
    expect(result.success).toBe(false);
  });

  it("accepts a workflow with a valid step", () => {
    const parsed = createWorkflowInputSchema.parse({
      name: "Triage",
      description: "",
      trigger: "manual",
      steps: [{ id: "step-1", kind: "inference", label: "Classify", onError: "fail", timeoutMs: 30_000 }],
    });
    expect(parsed.steps).toHaveLength(1);
    expect(parsed.steps[0]?.agentId).toBeUndefined();
  });
});

describe("payment settlement invariants", () => {
  const intent = paymentIntentSchema.parse({
    id: ID,
    organizationId: ORG,
    planId: "starter",
    network: "evm",
    status: "pending",
    amountMinor: 2900,
    currency: "USD",
    chainId: 1,
    recipientAddress: "0x0000000000000000000000000000000000000001",
    reference: "inv_001",
    expiresAt: NOW,
    metadata: {},
    createdAt: NOW,
    updatedAt: NOW,
  });

  const transaction = paymentTransactionSchema.parse({
    id: "33333333-3333-4333-8333-333333333333",
    intentId: ID,
    organizationId: ORG,
    network: "evm",
    status: "finalized",
    verification: "verified",
    txHash: "0x" + "a".repeat(64),
    fromAddress: "0x0000000000000000000000000000000000000002",
    toAddress: "0x0000000000000000000000000000000000000001",
    amountMinor: 2900,
    confirmations: 12,
    observedAt: NOW,
    settledAt: NOW,
    metadata: {},
  });

  it("accepts a matching, verified settlement", () => {
    expect(paymentSettlementSchema.safeParse({ intent, transaction }).success).toBe(true);
  });

  it("rejects a network mismatch", () => {
    const mismatch = { ...transaction, network: "solana" as const };
    expect(paymentSettlementSchema.safeParse({ intent, transaction: mismatch }).success).toBe(false);
  });

  it("rejects an amount mismatch", () => {
    const mismatch = { ...transaction, amountMinor: 100 };
    expect(paymentSettlementSchema.safeParse({ intent, transaction: mismatch }).success).toBe(false);
  });

  it("rejects an unverified transaction", () => {
    const unverified = { ...transaction, verification: "pending" as const };
    expect(paymentSettlementSchema.safeParse({ intent, transaction: unverified }).success).toBe(
      false,
    );
  });
});
