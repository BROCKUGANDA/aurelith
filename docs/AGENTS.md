# AURELITH — Agents

**Snapshot 2026-11-26, turn 8.** Everything here is read from the implementation:

| Source | What it provides |
|---|---|
| `functions/src/orchestration/state-machine.ts` | 15 states, the transition table, guards, persisted-status mapping |
| `functions/src/orchestration/runtime.ts` | `executeAgentPlan`, budgets, step log shape |
| `functions/src/orchestration/authorize.ts` | `authorizeToolCall` — the per-step gate |
| `functions/src/orchestration/tool-registry.ts` | `ToolDefinition`, platform ceilings, registry validation |
| `functions/src/orchestration/tools/*.ts` | the two registered tools |
| `functions/src/modules/agent-runs.ts` | `startAgentRun`, `approveAgentRunStep`, `cancelAgentRun`, persistence |
| `docs/DATABASE.md` §3.10 | the contract for `agent_runs` |

The governing principle: **the model is never in the trust path.** Today there is no model at all — the
plan is data supplied by an authenticated caller, every step is re-authorized, and the verifier is a
deterministic check. `CLASSIFYING` and `PLANNING` exist so a future planner plugs into a contract that
already has the right phases.

---

## 1. The state machine (15 phases)

`RUN_STATES`, exactly as declared:

`CREATED` · `VALIDATING` · `CLASSIFYING` · `POLICY_CHECK` · `PLANNING` · `AWAITING_APPROVAL` ·
`EXECUTING` · `VERIFYING` · `COMPLETED` · `FAILED` · `CANCELLED` · `REJECTED` · `TIMED_OUT` ·
`PAUSED` · `REQUIRES_REAUTH`

**Terminal** (`TERMINAL_STATES`): `COMPLETED`, `FAILED`, `CANCELLED`, `REJECTED`, `TIMED_OUT`. They have
no outgoing edges at all, and `assertTransition` refuses to leave them even if a caller tries.

### 1.1 Transition table

`TRANSITIONS` is the complete edge list — anything absent is illegal. Every edge carries a guard.

| From | To | Guard |
|---|---|---|
| `CREATED` | `VALIDATING` | `always` |
| | `CANCELLED`, `FAILED` | `always` |
| `VALIDATING` | `CLASSIFYING` | `always` |
| | `REJECTED`, `FAILED`, `CANCELLED` | `always` |
| `CLASSIFYING` | `POLICY_CHECK` | `always` |
| | `FAILED`, `CANCELLED` | `always` |
| `POLICY_CHECK` | `PLANNING` | `always` |
| | `REJECTED`, `FAILED`, `CANCELLED` | `always` |
| `PLANNING` | `EXECUTING` | `always` |
| | `AWAITING_APPROVAL` | `always` |
| | `FAILED`, `CANCELLED` | `always` |
| `AWAITING_APPROVAL` | **`EXECUTING`** | **`approvalGranted`** |
| | `REJECTED`, `PAUSED`, `CANCELLED`, `TIMED_OUT` | `always` |
| `EXECUTING` | `VERIFYING` | `always` |
| | `AWAITING_APPROVAL`, `PAUSED`, `REQUIRES_REAUTH` | `always` |
| | `FAILED`, `CANCELLED`, `TIMED_OUT` | `always` |
| `VERIFYING` | **`COMPLETED`** | **`verifierPassed`** |
| | `FAILED`, `TIMED_OUT`, `CANCELLED` | `always` |
| `PAUSED` | `EXECUTING` | `always` |
| | `REQUIRES_REAUTH`, `FAILED`, `CANCELLED`, `TIMED_OUT` | `always` |
| `REQUIRES_REAUTH` | **`EXECUTING`** | **`reauthCompleted`** |
| | `FAILED`, `CANCELLED`, `TIMED_OUT` | `always` |
| `COMPLETED` · `FAILED` · `CANCELLED` · `REJECTED` · `TIMED_OUT` | — | no edges |

### 1.2 Guards fail closed

`GuardName` is `always | approvalGranted | verifierPassed | reauthCompleted`. Each guard reads a
`TransitionContext` field and requires it to be **exactly `true`**: `context.approvalGranted === true`.
An absent signal is a "no", never a "probably". Two consequences worth internalising:

- A resume from `AWAITING_APPROVAL` cannot happen because a timer fired; something must supply
  `approvalGranted`.
- `COMPLETED` cannot be reached without `verifierPassed`. A run that skips the verifier ends in
  `FAILED`, not `COMPLETED`.

### 1.3 Persisted status is a projection

Two fields are written in the same update: `phase` (internal, authoritative) and `status` (the
six-value enum dashboards and rules already speak). `persistedStatusFor`:

| Phase | `status` |
|---|---|
| `CREATED`, `VALIDATING`, `CLASSIFYING`, `POLICY_CHECK`, `PLANNING` | `queued` |
| `EXECUTING`, `VERIFYING` | `running` |
| `AWAITING_APPROVAL`, `PAUSED`, `REQUIRES_REAUTH` | `paused` |
| `COMPLETED` | `completed` |
| `FAILED`, `REJECTED`, `TIMED_OUT` | `failed` |
| `CANCELLED` | `cancelled` |

Three mappings are lossy on their own — `REJECTED → failed`, `TIMED_OUT → failed`,
`REQUIRES_REAUTH → paused` — and are acceptable **only** because `phase` is on the same document. A
writer that sets `status` without `phase` is a defect. `isPersistedTerminal()` treats
`completed`/`failed`/`cancelled` as final.

---

## 2. Tool contract

A tool is invocable **only because it is registered** (`createToolRegistry`). The registry validates at
module load and throws on: duplicate ids, a timeout above `MAX_TOOL_TIMEOUT_MS` (30 000), retry attempts
above `MAX_TOOL_ATTEMPTS` (2), a missing input or output schema, and a missing permission list (fail
closed).

```ts
interface ToolDefinition {
  toolId: string;
  name: string;
  description: string;
  inputSchema: z.ZodTypeAny;
  outputSchema: z.ZodTypeAny;
  requiredPermissions: { entitlements?: readonly string[]; roles?: readonly SystemRoleKey[] };
  executionEnvironment: "server";          // only "server" exists
  timeoutMs: number;                       // ≤ 30 000
  retryPolicy: { maxAttempts: number; backoffMs: number }; // ≤ 2 attempts
  idempotencyPolicy: "required" | "none";
  requiresApproval: boolean;
  auditPolicy: { auditInput: boolean; auditOutput: boolean };
}
```

`tools/index.ts` additionally asserts **wiring**: every definition has an executor and every executor has
a definition, or import throws. A tool can never be listed but unrunnable, or runnable but invisible to
authorization.

### 2.1 The two registered tools

| | `usage.summary` | `org.members.list` |
|---|---|---|
| File | `orchestration/tools/usage-summary.ts` | `orchestration/tools/org-members.ts` |
| Input | `{ orgId, period?: "YYYY-MM" }` | `{ orgId, status?, pageSize? (1–100, default 25), cursor? }` |
| Output | `{ scope, period, metrics: Record<string, number>, total }` | `{ orgId, members: [{ memberId, uid, email, roleIds, status, invitationExpiresAtMs }], nextCursor }` |
| Entitlement | — | **`organization.members`** |
| Roles (set semantics) | `org.owner`, `org.admin`, `org.member`, `org.billing`, `project.editor`, `project.viewer` | `org.owner`, `org.admin` |
| `requiresApproval` | **false** | **true** |
| `timeoutMs` | 5 000 | 10 000 |
| `retryPolicy` | 1 attempt, 0 backoff | 1 attempt, 0 backoff |
| `idempotencyPolicy` | `none` (pure read) | `none` (pure read) |
| `auditPolicy` | input ✓ / output ✗ | input ✓ / output ✗ |

`org.members.list` is approval-gated because it exposes staff identities and pending-invite addresses;
the permission check alone is not considered sufficient to run it unattended.

**Role model note.** `RequiredPermissions.roles` takes the canonical six system keys and is evaluated
with set semantics (`hasAny`), not a scalar rank. That mirrors ADR-008 and `firestore.rules`, which
reads `memberships.roleIds` and validates `validRoleIds()` (non-empty list, ≤ 10 entries). A membership
can hold several roles and the permission set is their union.

---

## 3. Authorization: the model never decides

`authorizeToolCall({ registry, authz }, caller, toolId, input, now)` runs **before every step**, twice
(pre-flight and again immediately before execution):

1. **Unknown tool** → denied. A caller or a model cannot invent a capability.
2. **Input schema** → `parseWithSchema`; a failure reports the **field path, never the value**.
3. **Entitlements** → every listed key must be active for the org.
4. **Roles** → at least one listed canonical role key must be held (`memberships.roleIds.hasAny([...])`, set semantics — a role never subtracts, ADR-008).

Every denial becomes a step with `status: "denied"` and an `errorCode`; the run continues or halts
according to the tool's `onDenied` policy. The plan itself is data — it is stored on the run document
(`agent_runs.plan`) and re-read on resume, so a client cannot smuggle a different plan into a resumed
run.

**Output is validated, never coerced.** If a tool's return value fails its `outputSchema`
(`runtime.ts:343`), the step is recorded `status: "error"` with `errorCode: "AGENT_EXECUTION_FAILED"`
and the run moves to `FAILED`. There is no "repair the output" path, because a repair path is how a
malformed payload becomes a trusted one.

---

## 4. Budgets

| Limit | Default (`DEFAULT_RUN_LIMITS`) | Platform ceiling (`PLATFORM_RUN_LIMITS`) |
|---|---|---|
| `maxSteps` | 20 | **200** |
| `maxWallClockMs` | 60 000 | **600 000** (10 min) |
| `maxToolCalls` | 20 | **200** |

`resolveRunLimits` lets a caller ask for **less**, never more:

- above the platform ceiling → `DOCUMENT_INVALID` / `run_limit_above_platform_cap` with
  `{ limit, requested, cap }` in the diagnostics;
- a plan longer than `maxSteps` → `DOCUMENT_INVALID` / `plan_exceeds_max_steps` at start time, before
  any tool runs;
- wall clock exceeded → `move("TIMED_OUT")`, terminal state `TIMED_OUT`, `errorCode: AGENT_TIMEOUT`;
- step or tool-call cap reached → `FAILED` with `errorCode: AGENT_EXECUTION_FAILED`.

The runtime also checks `isCancelled()` **before each step**, which is what makes cancellation
cooperative and bounded: a run stops at a step boundary, never mid-tool.

---

## 5. Approvals

- TTL: **15 minutes** (`APPROVAL_TTL_MS = 15 * 60 * 1000`), `expiresAt` stored on the approval entry.
- Cap: **20** approval-gated steps per run (`MAX_APPROVALS_PER_RUN`); a plan exceeding it is rejected at
  start (`DOCUMENT_INVALID` / `approvals_cap_exceeded`).
- **Single use.** A decision is applied once; a second call returns `alreadyDecided: true` with the
  existing verdict instead of erroring.
- **Admin only.** `requireOrgRole(caller, run.orgId, ["owner", "admin"])` plus the `agents.execute`
  entitlement. A plain member cannot approve their own gated step.
- **Expiry is a state transition**, not a timeout error: the approval becomes `expired`, the run moves to
  `TIMED_OUT` / `status: failed` / `errorCode: AGENT_TIMEOUT`, and `agent.run.approval_expired` is audited.
- **It is swept, not lazy (X7).** `expireWorkflowApprovals` (`functions/src/workflows/expiry.ts`) runs every
  5 minutes, scans up to 100 `agent_runs where status == "paused"` per tick, selects entries with
  `status == "pending" && expiresAtMs <= now`, and writes `status: "failed"`, `phase: "TIMED_OUT"`,
  `errorCode: "AGENT_TIMEOUT"`, `endedAt`, flipping each expired entry to `expired` with `decidedAt`.
  It then audits and sends one `approval_expired` notification to the run's `triggeredBy.id`, idempotency
  key `approval_expired:<runId>:<approvalId>`. The same sweep handles workflow runs (which go to
  `status: "timed_out"`, not `failed` — the two projections differ, see `docs/WORKFLOWS.md` §5).
  The decision callable still checks `expiresAtMs` itself, so a late decision and the sweep cannot both
  apply: whichever runs second sees a non-`pending` entry / non-`paused` run.

---

## 6. Audit

Every run writes append-only `audit_events` with `orgId`, `actor { uid, type, roleIds }`,
`targetPath: agent_runs/<runId>`, `targetId`, `correlationId`, optional `ip`:

| Action | When | Payload |
|---|---|---|
| `agent.run.started` | run created | `agentId`, `planSteps`, `maxSteps`, `maxToolCalls` |
| `agent.run.step` | after each pass | step `index`, `kind`, status, `durationMs` |
| `agent.run.approval_granted` | approval approved | `approvalId`, `stepIndex` |
| `agent.run.approval_denied` | approval denied | `approvalId`, `stepIndex` |
| `agent.run.approval_expired` | TTL passed | `approvalId`, `stepIndex` |
| `agent.run.cancelled` | cancellation accepted | `status`, `reason` |

Per-step audit is written **outside** the run transaction on purpose: the audit log is append-only and
must never block or roll back execution state.

---

## 7. Callable surface

All three are callables (`defineCallable`), so each requires a verified ID token **and** an App Check
token, and each returns the wire error shape from `lib/errors.ts`.

### 7.1 `startAgentRun`

`{ timeoutSeconds: 120, memory: "512MiB", consumeAppCheckToken: true }`

```ts
// startSchema
{
  orgId: string,
  agentId: string,
  projectId?: string,
  input: { objective: string (1..2000), params?: Record<string, unknown> },
  plan: Array<{ toolId: string (1..64), input: unknown }> (1..200),   // planStepSchema
  limits?: { maxSteps?: int 1..200, maxWallClockMs?: int 1..600000, maxToolCalls?: int 1..200 },
}
```

Returns the outcome of the **first execution pass** (synchronous), not a queued handle:

```json
{ "runId": "…", "status": "paused", "phase": "AWAITING_APPROVAL",
  "stepCount": 1, "toolCallCount": 0,
  "pendingApproval": { "approvalId": "…", "stepIndex": 0 } }
```

Errors: `AGENT_PERMISSION_DENIED` (`agent_missing`, `agent_not_active`, `agent_org_mismatch`, tool
denials), `ENTITLEMENT_DENIED` (missing `agents.execute`), `DOCUMENT_INVALID`
(`plan_exceeds_max_steps`, `approvals_cap_exceeded`, `run_limit_above_platform_cap`),
`AGENT_EXECUTION_FAILED`, `AGENT_TIMEOUT`.

### 7.2 `approveAgentRunStep`

`{ timeoutSeconds: 120, memory: "512MiB", consumeAppCheckToken: true }`

```ts
// approveSchema
{ runId: string, approvalId: string, decision: "approve" | "deny", note?: string (≤500) }
```

| Decision | Effect |
|---|---|
| `approve` | approval `approved` + `decidedBy`/`decidedAt`; run resumes (`AWAITING_APPROVAL → EXECUTING`, guard `approvalGranted`) |
| `deny` | approval `denied` + `note`; run → `phase: REJECTED`, `status: failed`, `errorCode: AGENT_PERMISSION_DENIED` |
| expired | approval `expired`; run → `phase: TIMED_OUT`, `status: failed`, `errorCode: AGENT_TIMEOUT` |

Errors: `AUTH_DENIED` (not owner/admin), `DOCUMENT_INVALID` (`approval_missing`, `run_missing`,
`approval_malformed`), `SYNC_CONFLICT` (`run_already_finished`), `AGENT_TIMEOUT` (`approval_expired`).

### 7.3 `cancelAgentRun`

`{ timeoutSeconds: 30, consumeAppCheckToken: true }`

```ts
// cancelSchema
{ runId: string, reason?: string (≤500) }
```

Any `member`/`admin`/`owner` of the run's org may cancel. An already-terminal run returns
`alreadyTerminal: true` and changes nothing. Otherwise: `status: cancelled`, `phase: CANCELLED`,
`endedAt`, `cancelledBy`, `cancelReason`; audit `agent.run.cancelled`.

---

## 8. The two sequences that matter

### 8.1 Approval-gated run

```mermaid
sequenceDiagram
    autonumber
    participant C as Client (member+)
    participant S as startAgentRun
    participant RT as executeAgentPlan
    participant A as authorizeToolCall
    participant T as org.members.list
    participant AP as approveAgentRunStep
    participant F as Firestore

    C->>S: { orgId, agentId, input, plan, limits }
    S->>S: role + agents.execute entitlement + agent active
    S->>RT: executeAgentPlan(plan, limits)
    RT->>A: pre-flight authorize(every step)
    A-->>RT: denied → plan rejected before any tool runs
    RT->>RT: move POLICY_CHECK → PLANNING
    RT->>RT: step requires approval → move AWAITING_APPROVAL
    RT-->>S: { pendingApproval: { approvalId, stepIndex } }
    S->>F: run status=paused phase=AWAITING_APPROVAL + approvals[pending]
    S-->>C: { runId, status: "paused", pendingApproval }
    C->>AP: { runId, approvalId, decision: "approve" }
    AP->>AP: owner/admin + agents.execute; TTL 15 min; single use
    AP->>F: approval approved (decidedBy, decidedAt) + audit approval_granted
    AP->>RT: resume from stepIndex with approvalGranted = true
    RT->>A: authorize again (immediately before execution)
    A-->>RT: allowed
    RT->>T: execute → output validated against outputSchema
    T-->>RT: { orgId, members, nextCursor }
    RT->>RT: move VERIFYING → COMPLETED only with verifierPassed
    RT-->>AP: { phase: "COMPLETED", status: "completed" }
    AP->>F: terminal status + endedAt + audit
    AP-->>C: { status: "completed", phase: "COMPLETED" }
```

### 8.2 Denied tool call

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant S as startAgentRun
    participant RT as executeAgentPlan
    participant A as authorizeToolCall
    participant F as Firestore

    C->>S: plan includes a tool the caller may not use
    S->>RT: executeAgentPlan(plan, limits)
    RT->>A: pre-flight authorize(toolId, input)
    A->>A: registered? input schema? entitlement? org role?
    A-->>RT: { allowed: false, reason }
    RT->>RT: append step { status: "denied", errorCode, toolKey }
    Note over RT: the tool is never executed — no side effect, no network call
    RT->>RT: onDenied = halt → move REJECTED / FAILED
    RT-->>S: { phase: "FAILED", errorCode: "AGENT_PERMISSION_DENIED" }
    S->>F: terminal status + steps[] + audit agent.run.step
    S-->>C: { status: "failed", phase: "FAILED", errorCode: "AGENT_PERMISSION_DENIED" }
```

---

## 9. What is not implemented

| Missing | Reality |
|---|---|
| A model-driven planner | `CLASSIFYING`/`PLANNING` are pass-through phases; the plan is caller-supplied data |
| More than two tools | The registry has exactly `usage.summary` and `org.members.list` |
| Tool retries beyond 1 | `MAX_TOOL_ATTEMPTS = 2` is a ceiling; both registered tools declare 1 attempt |
| Idempotent tools | Both declare `idempotencyPolicy: "none"` — safe only because both are pure reads |
| Web UI that starts a run | `apps/web` persists agents in Dexie; nothing calls `startAgentRun` (`docs/QA_MATRIX.md` #22) |
| Agent-version pinning at run time | `agentVersionId` is written as `null`; the run pins `agentId` only |
| Cross-run memory | `memoryScope` exists on the version contract; the runtime never reads or writes memory |
| Streaming run progress | A run is synchronous per pass; there is no subscription or stream |
| Approval sweep bound | 100 paused runs per tick, no alert when the backlog exceeds it; a run paused longer than a tick interval may be reported by the sweep up to ~5 minutes late |
| Cost accounting | `costMinor` is initialised to 0 and never incremented in this module |
