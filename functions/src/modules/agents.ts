/**
 * Agent run gate.
 *
 * The orchestrator (later) must call this before starting a run. It answers one
 * question — may this org/user run this agent, with this much estimated budget,
 * within the configured step ceiling — and never starts anything itself.
 *
 * The agent's org binding is read from the agent document, so a caller cannot
 * pair their own org id with someone else's agent.
 */

import { z } from "zod";
import { Collections, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { AurelithError } from "../lib/errors";
import { documentIdSchema } from "../lib/validation";
import { CONTRIBUTOR_ROLE_KEYS, findActiveEntitlement, requireAnyRole } from "../lib/authz";
import { readBoolean, readNumber, readString } from "../lib/values";

const assertAgentRunSchema = z
  .object({
    orgId: documentIdSchema(),
    agentId: documentIdSchema(),
    /** Conservative pre-run estimate; the orchestrator must not under-report. */
    estimatedTokens: z.number().int().min(0).max(2_000_000).default(0),
    /** Number of steps the orchestrator intends to take. */
    steps: z.number().int().min(1).max(500).default(1),
  })
  .strict();

/** Hard ceiling regardless of what an agent document claims. */
export const PLATFORM_MAX_STEPS = 100;

export const assertAgentRunAllowed = defineCallable(
  { timeoutSeconds: 20 },
  assertAgentRunSchema,
  async ({ caller, data, authz, nowMs }) => {
    requireAnyRole(caller, data.orgId, CONTRIBUTOR_ROLE_KEYS);

    const snap = await getDb().collection(Collections.agents).doc(data.agentId).get();
    if (!snap.exists) {
      throw new AurelithError("AGENT_PERMISSION_DENIED", "Agent not found.", {
        reason: "agent_missing",
      });
    }

    const agentOrgId = readString(snap.get("orgId"));
    if (agentOrgId !== data.orgId) {
      // Cross-tenant attempt: report as permission denied, never "not found vs
      // forbidden" differences that leak existence across tenants.
      throw new AurelithError("AGENT_PERMISSION_DENIED", undefined, { reason: "agent_org_mismatch" });
    }

    const status = readString(snap.get("status")) ?? "unknown";
    if (status !== "active") {
      throw new AurelithError("AGENT_PERMISSION_DENIED", undefined, {
        reason: "agent_not_active",
        diagnostics: { status },
      });
    }
    if (readBoolean(snap.get("enabled")) === false) {
      throw new AurelithError("AGENT_PERMISSION_DENIED", undefined, { reason: "agent_disabled" });
    }

    const agentMaxSteps = readNumber(snap.get("maxSteps")) ?? PLATFORM_MAX_STEPS;
    const effectiveMaxSteps = Math.min(agentMaxSteps, PLATFORM_MAX_STEPS);
    if (data.steps > effectiveMaxSteps) {
      throw new AurelithError("AGENT_PERMISSION_DENIED", "Step budget exceeded for this agent.", {
        reason: "steps_exceeded",
        diagnostics: { requested: data.steps, maxSteps: effectiveMaxSteps },
      });
    }

    const requiredKey = readString(snap.get("requiredEntitlement")) ?? "agents.basic";
    const entitlements = await authz.getEntitlementsForOrg(data.orgId);

    const agentEntitlement = findActiveEntitlement(
      entitlements,
      { key: requiredKey, units: 1 },
      nowMs,
    );
    if (agentEntitlement === undefined) {
      throw new AurelithError("AGENT_PERMISSION_DENIED", undefined, {
        reason: "missing_agent_entitlement",
        diagnostics: { key: requiredKey },
      });
    }

    const budgetKey = "inference.tokens.monthly";
    const budget = findActiveEntitlement(entitlements, { key: budgetKey }, nowMs);
    if (budget === undefined) {
      throw new AurelithError("ENTITLEMENT_DENIED", undefined, {
        reason: "missing_inference_budget",
        diagnostics: { key: budgetKey },
      });
    }
    const remaining = budget.quotaRemaining;
    if (remaining !== undefined && remaining < data.estimatedTokens) {
      throw new AurelithError("INFERENCE_QUOTA_EXCEEDED", undefined, {
        reason: "insufficient_token_budget",
        diagnostics: { remaining, estimatedTokens: data.estimatedTokens },
      });
    }

    return {
      allowed: true as const,
      orgId: data.orgId,
      agentId: data.agentId,
      requiredEntitlement: requiredKey,
      maxSteps: effectiveMaxSteps,
      requestedSteps: data.steps,
      budget: {
        key: budgetKey,
        remaining: remaining ?? null,
        estimatedTokens: data.estimatedTokens,
      },
      checkedAtMs: nowMs,
    };
  },
);
