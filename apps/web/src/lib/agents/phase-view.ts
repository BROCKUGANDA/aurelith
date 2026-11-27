import type { RunPhase, RunStatus } from "@/lib/data/schemas";

/**
 * Phase → operator-facing view. `status` is the six-value projection; `phase` is
 * authoritative, so three `paused` situations must not read the same.
 */

export interface PhaseView {
  readonly label: string;
  readonly status: RunStatus;
  readonly tone: "neutral" | "accent" | "success" | "warning" | "danger" | "info";
  readonly awaitingApproval: boolean;
  readonly terminal: boolean;
  readonly description: string;
}

export const PHASE_VIEWS: Readonly<Record<RunPhase, PhaseView>> = {
  CREATED: { label: "Created", status: "queued", tone: "neutral", awaitingApproval: false, terminal: false, description: "Run accepted; nothing executed yet." },
  VALIDATING: { label: "Validating", status: "queued", tone: "neutral", awaitingApproval: false, terminal: false, description: "Checking the plan against tool schemas and limits." },
  CLASSIFYING: { label: "Classifying", status: "queued", tone: "neutral", awaitingApproval: false, terminal: false, description: "Structural classification; model output never grants authority." },
  POLICY_CHECK: { label: "Policy check", status: "queued", tone: "neutral", awaitingApproval: false, terminal: false, description: "Entitlement and role authorization for every planned tool." },
  PLANNING: { label: "Planning", status: "queued", tone: "neutral", awaitingApproval: false, terminal: false, description: "Validating the selected model or caller plan against registry grants and budgets." },
  AWAITING_APPROVAL: { label: "Awaiting approval", status: "paused", tone: "warning", awaitingApproval: true, terminal: false, description: "A gated step needs an admin decision before it may run." },
  EXECUTING: { label: "Executing", status: "running", tone: "accent", awaitingApproval: false, terminal: false, description: "Running authorized steps." },
  VERIFYING: { label: "Verifying", status: "running", tone: "accent", awaitingApproval: false, terminal: false, description: "Checking the run's verifier verdict." },
  COMPLETED: { label: "Completed", status: "completed", tone: "success", awaitingApproval: false, terminal: true, description: "Finished and verified." },
  FAILED: { label: "Failed", status: "failed", tone: "danger", awaitingApproval: false, terminal: true, description: "A step failed irrecoverably." },
  CANCELLED: { label: "Cancelled", status: "cancelled", tone: "neutral", awaitingApproval: false, terminal: true, description: "Cancelled by a member." },
  REJECTED: { label: "Rejected", status: "failed", tone: "danger", awaitingApproval: false, terminal: true, description: "An approval was denied, or policy rejected the plan." },
  TIMED_OUT: { label: "Timed out", status: "failed", tone: "warning", awaitingApproval: false, terminal: true, description: "Wall clock or approval TTL elapsed." },
  PAUSED: { label: "Paused", status: "paused", tone: "warning", awaitingApproval: false, terminal: false, description: "Paused by the operator or a policy hold." },
  REQUIRES_REAUTH: { label: "Re-authentication required", status: "paused", tone: "warning", awaitingApproval: false, terminal: false, description: "A sensitive step needs a fresh sign-in." },
};

export function phaseView(phase: RunPhase): PhaseView {
  return PHASE_VIEWS[phase];
}

/** Tool surface the operator sees *before* approving anything (mirrors the registry). */
export interface ToolRequirement {
  readonly toolId: string;
  readonly label: string;
  readonly requiresApproval: boolean;
  readonly entitlement: string | null;
  readonly roles: readonly string[];
  readonly summary: string;
}

export const TOOL_REQUIREMENTS: readonly ToolRequirement[] = [
  {
    toolId: "usage.summary",
    label: "Usage summary",
    requiresApproval: false,
    entitlement: null,
    roles: ["org.owner", "org.admin", "org.member", "org.billing", "project.editor", "project.viewer"],
    summary: "Reads the period usage counters for this organization. Pure read, no approval.",
  },
  {
    toolId: "org.members.list",
    label: "List organization members",
    requiresApproval: true,
    entitlement: "organization.members",
    roles: ["org.owner", "org.admin"],
    summary:
      "Exposes staff identities and pending-invite addresses, so it is approval-gated even for admins.",
  },
  {
    toolId: "knowledge.retrieve",
    label: "Retrieve knowledge",
    requiresApproval: false,
    entitlement: "knowledge.read",
    roles: ["org.owner", "org.admin", "org.member", "project.editor", "project.viewer"],
    summary: "Retrieves caller-readable knowledge chunks; document and collection ACLs still apply.",
  },
  {
    toolId: "documents.summarize",
    label: "Summarize document",
    requiresApproval: false,
    entitlement: "knowledge.read",
    roles: ["org.owner", "org.admin", "org.member", "project.editor", "project.viewer"],
    summary: "Bounded extractive summary of current document chunks; no model-generated summary.",
  },
  {
    toolId: "integration.webhook.deliver",
    label: "Deliver approved webhook",
    requiresApproval: true,
    entitlement: "integrations.connect",
    roles: ["org.owner", "org.admin"],
    summary: "Queues an idempotent signed webhook; admin approval and a connected subscription are required.",
  },
];

export function toolRequirement(toolId: string): ToolRequirement | null {
  return TOOL_REQUIREMENTS.find((tool) => tool.toolId === toolId) ?? null;
}

export interface PendingApprovalView {
  readonly approvalId: string;
  readonly stepIndex: number;
  readonly toolId: string;
  readonly expiresAt: string | null;
  readonly requirement: ToolRequirement | null;
}

/** First pending approval in the run, if any. Single-use, per step. */
export function pendingApproval(run: {
  readonly approvals: readonly {
    readonly approvalId: string;
    readonly stepIndex: number;
    readonly toolId: string;
    readonly status: string;
    readonly expiresAt: string | null;
  }[];
}): PendingApprovalView | null {
  const approval = run.approvals.find((entry) => entry.status === "pending");
  if (approval === undefined) return null;
  return {
    approvalId: approval.approvalId,
    stepIndex: approval.stepIndex,
    toolId: approval.toolId,
    expiresAt: approval.expiresAt,
    requirement: toolRequirement(approval.toolId),
  };
}

/** Steps that ended in a denial carry the server's code and must not be retried. */
export function deniedSteps(run: {
  readonly steps: readonly { readonly index: number; readonly status: string; readonly errorCode: string | null }[];
}): readonly { readonly index: number; readonly errorCode: string | null }[] {
  return run.steps
    .filter((step) => step.status === "denied")
    .map((step) => ({ index: step.index, errorCode: step.errorCode }));
}

export function budgetUsage(run: {
  readonly stepCount: number;
  readonly toolCallCount: number;
  readonly limits: { readonly maxSteps: number; readonly maxWallClockMs: number; readonly maxToolCalls: number };
}): { steps: number; tools: number } {
  return {
    steps: run.limits.maxSteps === 0 ? 0 : Math.min(1, run.stepCount / run.limits.maxSteps),
    tools: run.limits.maxToolCalls === 0 ? 0 : Math.min(1, run.toolCallCount / run.limits.maxToolCalls),
  };
}
