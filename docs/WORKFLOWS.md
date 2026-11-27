# AURELITH — Workflows

**Snapshot 2026-11-26, turn 13.** The workflow engine is implemented in
`functions/src/workflows/`. This edition is synced to the runtime corrections **D1–D4** (real parallel
fan-out, `REJECTED` in the phase union, typed approval expiry, a lease heartbeat) and to the test that
measures them. It mirrors `docs/AGENTS.md`: contracts first, then state machine, authorization,
triggers, diagrams, honest gaps.

| Source | What it provides |
|---|---|
| `workflows/types.ts` | `WorkflowDefinition`, node/edge schemas, the node-type registry, limits, `WORKFLOW_RUN_STATUS`, `NODE_STATES` |
| `workflows/status.ts` | `PHASE_STATUS` / `STATUS_PHASE`, the phase→status projection and its compile-time exhaustiveness assertions |
| `workflows/validate.ts` | the 25-code validation result set |
| `workflows/runtime.ts` | topological execution, parallel fan-out, checkpoints, branches, error routes, budgets, parking |
| `workflows/executors.ts` | per-node executors (model, knowledge, HTTP, branch, approval, output) |
| `workflows/lease.ts` | `RUN_LEASE_MS`, `computeLeaseTarget`, `shouldStartScheduledRun` |
| `workflows/callables.ts` | validate/publish/start/approve/cancel |
| `workflows/schedule.ts` | 5-minute scheduler, lease claim, `nextRunAt` advance |
| `workflows/webhook.ts` | HMAC-authenticated, idempotent HTTPS trigger |
| `functions/CONTRACT_NOTES.md` | the persisted field names |

---

## 1. Definition model

### 1.1 `workflows/{workflowId}` — the editable shell

| Field | Type | Notes |
|---|---|---|
| `orgId` | string | tenant |
| `name` | string | 2–120 chars |
| `description` | string? | ≤ 500 |
| `status` | `draft\|published\|disabled` | |
| `draft` | `unknown` | editable `WorkflowDefinition`, validated at publish |
| `publishedVersion` | int | last published version number |
| `currentVersionId` / `publishedVersionId` | string? | pointers |
| `publishedAt` | Timestamp? | |
| `createdBy` / `createdAt` / `updatedAt` | string / Timestamp / Timestamp | |
| `schedule` | map? | `{ intervalMinutes, nextRunAt, nextRunAtMs, lockedUntil, lockedUntilMs, lastRunAt }` for scheduled workflows |

The workflow doc is client-writable by **org owner/admin only**. `workflow_versions` and
`workflow_runs` are server-only.

### 1.2 `workflow_versions/{versionId}` — immutable

| Field | Type | Notes |
|---|---|---|
| `versionId`, `orgId`, `workflowId` | string | |
| `version` | int | monotonic per workflow |
| `graph` | object | `{ name, description, trigger, nodes, edges, variables?, inputs?, outputs?, limits }` |
| `validation` | map | `{ valid, errors }` from `validateWorkflowDefinition` |
| `immutable` | bool | always `true` |
| `createdBy`, `createdAt` | string, Timestamp | |

A run pins `workflowVersionId`, so editing the draft after publish cannot change an in-flight run.
`publishWorkflow` writes the version and moves `publishedVersionId` in one transaction; a second publish
while one is in flight is rejected by the transaction's read check.

### 1.3 `workflow_runs/{runId}` — the run

| Field | Type | Notes |
|---|---|---|
| `orgId`, `workflowId`, `workflowVersionId` | string | version pin |
| `projectId` | string? / null | |
| `status` | string | `queued\|running\|paused\|completed\|failed\|timed_out\|rejected\|cancelled` — `WORKFLOW_RUN_STATUS`, 8 values |
| `phase` | string | `COMPLETED\|FAILED\|AWAITING_APPROVAL\|TIMED_OUT\|CANCELLED\|REJECTED` — `RuntimePhase`; **projected to `status` by `PHASE_STATUS`** (D2) |
| `trigger` | map | `{ type: "manual"\|"schedule"\|"webhook", id }` |
| `inputs` | map | |
| `nodeStates` | map | `<nodeId, { status, startedAtMs?, endedAtMs?, attempts, outputSummary?, output?, errorCode?, approvalId? }>` |
| `stepCount` | int | |
| `outputs` | map | terminal `output.return` values |
| `errorCode` | string? / null | |
| `approvals` | array<map> | `{ approvalId, nodeId, requestedAt, expiresAtMs, status, decidedBy?, decidedAt?, note? }` |
| `pendingApproval` | map? | `{ nodeId, approvalId }` when parked |
| `startedAt` / `endedAt` | Timestamp / Timestamp? | |
| `createdBy` / `correlationId` | string | scheduler uses `system:scheduler` |
| `createdAt` / `updatedAt` | Timestamp | |

Two shape notes matter:

- **There is no `budgets` field.** Limits live on the pinned version as `graph.limits` and the runtime
  reads them there. A budget snapshot on the run would be a denormalisation, not an existing field.
- **`lockedUntil` is not on the run.** It is `workflows.schedule.lockedUntil` — a short claim that
  prevents two scheduler ticks from starting the same interval. It is not a run-lifetime lease.

Webhook runs use the deterministic id
`wh_<sha256(workflowId + "\n" + idempotencyKey)[:30]>`.

### 1.4 Definition schema (zod, copied)

`workflowDefinitionSchema` (`types.ts`):

| Field | Type / constraints |
|---|---|
| `name` | string 2–120 |
| `description?` | string ≤ 500 |
| `trigger` | `manual` \| `schedule` \| `webhook` |
| `nodes` | array of `nodeSchema`, 1–40 |
| `edges` | array of `edgeSchema`, ≤ 240 |
| `variables?` | `Record<string, unknown>` |
| `inputs?` / `outputs?` | array of `portSpecSchema`, ≤ 20 each |
| `limits` | `{ maxNodes: int 1..40, maxSteps: int 1..200, maxWallClockMs: int 1000..600000, maxParallel: int 1..8 }` (strict) |

`nodeSchema`: `{ id: string 1..64, type: NODE_TYPES, name?: string ≤120, config: Record<string,unknown>,
onError?: string ≤80 }`. `edgeSchema`: `{ id?: string 1..64, from, to, label?: "true"|"false"|
"approved"|"denied"|"error" }`. `portSpecSchema`: `{ name 1..64, kind: "text"|"json"|"knowledge"|"any",
required?: bool }`.

---

## 2. Validation rules — 25 codes

**Exhaustive.** `validate.ts` contains **25 unique violation codes**; the table below contains the same
25. A single code can have several messages (notably `invalid_limits`, `branch_edges`,
`path_does_not_terminate`), and every branch is listed.

| Code | What it catches | Example violation |
|---|---|---|
| `invalid_definition` | the raw object fails `workflowDefinitionSchema` (up to 20 issues) | `name` missing, an unknown property, `limits` is a string |
| `empty_graph` | `nodes.length === 0` | `nodes: []` |
| `too_many_nodes` | more than `MAX_NODES` (40) nodes | 41 nodes |
| `invalid_node_id` | id does not match `[A-Za-z0-9_-]{1,64}` | `id: "fetch user"` |
| `duplicate_node_id` | two nodes share an id | two `generate` nodes with id `n1` |
| `unknown_node_type` | `type` is not in `NODE_TYPES` | `logic.loop` |
| `invalid_limits` | shape failure; a cap exceeded; or `maxNodes < actual nodes` | `maxParallel: 9`, or `maxNodes: 2` with 3 nodes |
| `missing_entry` | no node has `entry: true` | no `trigger.*` node |
| `multiple_entries` | more than one trigger node | `trigger.manual` + `trigger.schedule` |
| `trigger_mismatch` | entry node type disagrees with the declared `trigger` | `trigger: "manual"` with `trigger.schedule` |
| `invalid_config` | a node's `config` fails its registry schema | `ai.generate` with no `promptTemplate`, or `integration.http` with a non-URL |
| `branch_condition` | `logic.branch.config.condition` fails `conditionSchema` | `{op:"gt", left:…}` with no right, or an unknown operator |
| `approval_ttl` | `approval.human.ttlMs` is below 60 000 | `ttlMs: 30000` |
| `unsupported_error_route` | `onError` is not `fail_run`, `continue`, or `route:<existing-node>`; route is empty/self/missing | `onError: "retry"` or `route:ghost` |
| `dangling_edge` | `from` or `to` names a node that does not exist | edge to `missing` |
| `duplicate_edge` | same `from` and same `label` (including unlabelled) appears twice | two unlabelled edges `a → b` |
| `branch_edges` | a non-branch node uses `true`/`false` labels; **or** a branch does not have exactly one `true` and one `false` outgoing edge | `trigger.manual → a` labelled `true`; a branch with only `true` |
| `edge_type_mismatch` | port kinds are incompatible (`any` is a wildcard; otherwise exact) | `knowledge.retrieve` (`knowledge`) → `ai.generate` (`text`) |
| `cycle` | graph contains a directed cycle (including self-loop) | `a → b → a` |
| `unreachable_node` | not reachable from the entry | a second disconnected chain |
| `no_output_node` | no `output.return` exists | graph ends at an HTTP node |
| `output_unreachable` | an output exists but is unreachable | output attached to the disconnected chain |
| `path_does_not_terminate` | approval node is the entry; a trigger has incoming edges; or a non-terminal node has no outgoing edge | `approval.human` as the only node; `output.return` missing but an AI node sinks |
| `terminal_has_outgoing` | an `output.return` node has an outgoing edge | output → another node |
| `approval_edges` | approval node does not have exactly one outgoing edge labelled `approved` | approval → `true`, or two outgoing edges |

Validation is **advisory to the draft** (it can be saved invalid) and **mandatory to publish**: a
violation returns `WORKFLOW_INVALID` with the list, and no version is created.

---

## 3. Node types (registry)

`NODE_TYPES_REGISTRY` is the source of truth — timeout, retry and approval are not repeated in the
graph. `any` is a wildcard port; otherwise kinds must match exactly.

| Type | Purpose | Config schema summary | I/O | Timeout | Retry | Approval |
|---|---|---|---|---|---|---|
| `trigger.manual` | manual entry | `{}` | any → json | 1 s | 1 / 0 ms | no |
| `trigger.schedule` | scheduled entry | `intervalMinutes: int 5..1440` | any → json | 1 s | 1 / 0 ms | no |
| `trigger.webhook` | signed HTTPS entry | `secretRef?: 1..128` (documented next step; deployment HMAC today) | any → json | 1 s | 1 / 0 ms | no |
| `ai.generate` | model generation | `modelId? ≤128`, `promptTemplate 1..8000`, `maxOutputTokens? 1..8192` | text → text | 30 s | 2 / 500 ms | no |
| `knowledge.retrieve` | BM25/semantic retrieval | `k? 1..20`, `mode? auto\|lexical\|semantic`, `collectionId?` | text → knowledge | 15 s | 2 / 300 ms | no |
| `integration.http` | allowlisted outbound HTTP | `integrationId`, `method GET\|POST`, `url`, `headers?`, `body? ≤8000` | any → json | 15 s | 2 / 500 ms | no |
| `logic.branch` | conditional edge selection | `condition: unknown`, validated separately | any → any | 1 s | 1 / 0 ms | no |
| `logic.parallel` | logical fan-out marker | `{}` | any → any | 1 s | 1 / 0 ms | no |
| `approval.human` | park for a human decision | `ttlMs: 60 000..604 800 000`, `instructions? ≤500` | any → any | 1 s | 1 / 0 ms | **yes** |
| `output.return` | terminal result | `valueTemplate? ≤2000` | any → json | 1 s | 1 / 0 ms | no |

Platform caps: `MAX_NODES = 40`, `MAX_STEPS = 200`, `MAX_WALL_CLOCK_MS = 600 000`,
`MAX_PARALLEL = 8`.

**Parallel execution (D1, ceiling aligned in X8).** `logic.parallel` is a **real** fan-out. With two or
more successors the runtime executes each successor's *exclusive* reachable region concurrently, in chunks
of `min(max(limits.maxParallel ?? 4, 1), 8)`. There is now **one** ceiling: `MAX_PARALLEL = 8` is what
validation accepts, `HARD_MAX_PARALLEL = 8` is what the runtime enforces, and a definition above 8 is
rejected at publish (`invalid_limits`) instead of being silently clamped. Full semantics, the join rule
and the timing bounds are in §4.6.

---

## 4. Execution semantics

### 4.1 Dependency order

The runtime builds a deterministic topological order (Kahn's algorithm; input order breaks ties), throws
`WORKFLOW_INVALID / cycle` if it cannot consume every node, and starts by activating the single entry
node. Each node assembles input from run inputs plus its predecessors' outputs.

On success it activates successors; a `logic.branch` activates only the `true` or `false` edge that
matches the evaluated condition; a successful `approval.human` activates its `approved` edge.

### 4.2 Condition language

Values are either `{ type: "literal", value: string|number|boolean }` or
`{ type: "path", path: string }` (dot path into the run scope). Operators:

| Operator | Actual behaviour |
|---|---|
| `eq`, `neq` | finite numbers compare numerically; otherwise primitives are converted to strings and compared. `null`, objects and unresolved paths are not comparable: `eq` is false, `neq` is true |
| `gt`, `gte`, `lt`, `lte` | **numeric only**; non-numbers return false |
| `contains`, `startsWith` | string operation after primitive-to-string conversion; objects/null return false (the file comment says "string only" but the implementation converts numbers/booleans) |
| `exists` | true when the left resolves to a value that is neither `undefined` nor `null`; a literal always exists |
| malformed condition | **false** (`evaluateConditionInput` fail-closed) |
| operator missing a right side | throws `WORKFLOW_INVALID / condition_missing_right` (validation normally prevents this) |

### 4.3 Error routing

| `onError` | Effect |
|---|---|
| absent or `fail_run` | node marked failed, run `phase: FAILED`, `errorCode` propagated |
| `continue` | node marked failed, normal successors activated, run continues |
| `route:<nodeId>` | the target is activated directly, normal successors are not |

Retries occur **before** error routing and only for `TRANSIENT_CODES`: `NETWORK_UNAVAILABLE`,
`INTEGRATION_UNAVAILABLE`, `DATABASE_UNAVAILABLE`, `INFERENCE_TIMEOUT`, `AGENT_TIMEOUT`,
`STORAGE_UNAVAILABLE`. Attempt count is capped by the registry.

**Node timeout is special:** it maps to `phase: TIMED_OUT` / `errorCode: AGENT_TIMEOUT` and does not follow
`onError`.

### 4.4 Budgets

| Budget | Source | Breach |
|---|---|---|
| step count | `graph.limits.maxSteps` (≤ 200) | `TIMED_OUT` / **`WORKFLOW_STEP_LIMIT`** |
| wall clock | `graph.limits.maxWallClockMs` (≤ 600 000) | `TIMED_OUT` / **`AGENT_TIMEOUT`** |
| per-node timeout | registry `timeoutMs` | `TIMED_OUT` / **`AGENT_TIMEOUT`** |
| node count / fan-out | `graph.limits.maxNodes` (≤ 40), `maxParallel` (≤ 8) | publish rejected on node count or `maxParallel > 8`; the runtime uses `min(maxParallel ?? 4, 8)` |

### 4.5 Checkpoint and resume

`nodeStates` is the checkpoint. On a resumed execution:

- a node whose status is `succeeded` is **skipped**, its bounded output is restored, and its successors
  are activated again (without this propagation a resumed run would stall);
- `failed` and `skipped` nodes are skipped as terminal states;
- the entry/trigger node, if it already succeeded, is therefore **not executed again** — the approval
  path resumes the graph directly with `approvedNodes = { nodeId }`, so the trigger does not re-run;
- `startedAtMs` is read from the original run start, so **time spent paused counts toward the wall-clock
  budget**; a long approval can expire the run even before the approval TTL does;
- outputs persisted per node are capped at **8 KiB** (`MAX_PERSISTED_OUTPUT_BYTES`); the runtime keeps the
  full output in memory for the current pass but the checkpoint stores a bounded copy.

The runtime is **not exactly-once across external effects** unless each executor is idempotent: retry and
resume can repeat a side effect whose external system has no key. The HTTP executor inherits the
integration's idempotency behaviour; there is no generic workflow-level exactly-once claim.

### 4.6 Parallel fan-out (D1)

`runParallelGroup` runs when a `logic.parallel` node succeeds with **at least two distinct successors**;
with one successor it returns immediately and the sequential walk handles the node.

1. **Regions, not branches.** For each successor, the runtime computes its reachable set and subtracts
   every node reachable from any *other* successor. What is left is that branch's **exclusive** region.
   A node reachable from two branches — the join — belongs to no region, so it stays in the sequential
   walk and executes **exactly once**, after every branch has finished. That is what makes the join's
   input complete instead of first-writer-wins.
2. **Bounded concurrency.** Regions run `Promise.all`-style in chunks of
   `min(Math.max(limits.maxParallel ?? 4, 1), 8)`. Validation accepts only 1–8 (`MAX_PARALLEL`), so the
   `8` in the runtime is a defensive re-application of the same ceiling, not a silent truncation of a
   larger declared value.
3. **Serialized checkpoints.** Every node completion goes through one `checkpointNode` queue
   (`checkpointChain`), so concurrent branches never interleave writes to `nodeStates`. The checkpoint of
   a node that lost the abort race is never issued at all.
4. **`fail_run` aborts in-flight siblings.** The failing branch resolves an `abort` deferred; every other
   region races its current node against that promise, returns `{kind:"ok"}` without writing, and the
   group returns `{kind:"failed"}`. The run ends `FAILED` with the failing node's code. `continue` lets
   siblings finish and the run completes.
5. **Nested fan-out recurses** inside the branch that contains it, so a parallel node inside a parallel
   region cannot escape its chunk.
6. **`aborted` is checked between nodes**, so a region stops before starting its next node, not mid-flight;
   the in-flight node's executor keeps running to completion and its result is discarded.

The assertions are wall-clock **bounds**, deliberately loose so CI does not flake, and they are read
straight from `functions/test/unit/workflow-parallel.test.ts`:

| Case | Assertion in the suite |
|---|---|
| three 100 ms branches, `maxParallel = 3` | `elapsed ≥ 90 ms` and `< 230 ms` — i.e. roughly one delay, not three |
| the same branches, `maxParallel = 1` | `elapsed ≥ 280 ms` and `< 600 ms` — roughly three delays |
| `fail_run`, 10 ms failing branch, 300 ms siblings | `elapsed < 250 ms`, and `a:succeeded` / `c:succeeded` are **absent** from the checkpoint log |
| `continue`, same shape | run completes; `b` is `failed`, `a` / `c` / `join` are `succeeded` |

An earlier local run observed 121 ms / 321 ms / 111 ms / 14 ms for those four cases; that capture is no
longer cited as a repository artifact (X9 restricts citations to the canonical suites), and the suite
itself asserts bounds, not times. Treat the ratios — ~1× versus ~3× the branch delay — as the contract.

---

## 5. Approval

- The runtime parks **before** the approval node executes: `status: awaiting_approval`, `approvalId`,
  `phase: AWAITING_APPROVAL`, top-level `pendingApproval`.
- The TTL floor is **60 000 ms** (1 minute), max **7 days**; if `ttlMs` is absent the callable uses a
  24-hour default when creating the record.
- **Idempotent decisions (D3).** A second decision for an already-decided node returns the recorded
  decision with **`duplicate: true`** — `{runId, status, phase, decision, duplicate}` — read straight from
  the approval entry, including when the retry contradicts the first decision. It never re-applies a
  decision, never re-resumes a run, and never fails. This matches agent-run approval semantics; the
  earlier "second call is `DOCUMENT_INVALID / approval_missing`" behaviour is gone.
- **Who:** org owner or admin (`ADMIN_ROLE_KEYS = ["org.owner","org.admin"]`).

| Decision | Approval entry | Run document | Returned / thrown |
|---|---|---|---|
| approve | `status: approved`, `decidedBy`, `decidedAt`, optional `note` | resumes from the checkpoint, activates the `approved` edge | `{duplicate: false}` with the resulting phase |
| deny | `status: denied`, `decidedBy`, `decidedAt`, optional `note` | `status: rejected`, `phase: REJECTED`, `errorCode: AGENT_PERMISSION_DENIED`, `endedAt` | `{status:"rejected", phase:"REJECTED", duplicate:false}`; audit `workflow.run.approval_denied` |
| past TTL | `status: expired`, `decidedAt` | `status: timed_out`, `phase: TIMED_OUT`, `errorCode: AGENT_TIMEOUT`, `endedAt` | throws `AGENT_TIMEOUT / approval_expired`; audit `workflow.run.approval_expired` with the system actor `system:approval-expiry` |
| repeat any of the above | unchanged | unchanged | `{duplicate: true}` with the stored decision |

The expiry check runs **inside** the decision callable, on the approval's own `expiresAtMs`, before the
deny/approve branch — and, since X7, it also runs on a timer.

**`expireWorkflowApprovals`** — `schedule: "every 5 minutes"`, region `FUNCTIONS_REGION`, 300 s timeout,
256 MiB, `retryCount: 0`, up to `APPROVAL_SWEEP_LIMIT = 100` paused documents **per collection per tick**:

1. `workflow_runs where status == "paused" limit 100`; for each, `expiredPendingApprovals(approvals, now)`
   selects entries with `status == "pending"` and `expiresAtMs <= now`.
2. Inside a transaction it re-reads the run, re-checks `status == "paused"`, recomputes the expired set,
   then writes `status: timed_out`, `phase: TIMED_OUT`, `errorCode: AGENT_TIMEOUT`, `endedAt`, and flips
   each expired entry to `status: "expired"` with `decidedAt`.
3. Audit `workflow.run.approval_expired` (actor `system:approval-expiry`, `nodeIds` of every expired entry)
   and one `approval_expired` notification to the run's `createdBy`, idempotency key
   `approval_expired:<runId>:<approvalId>`.
4. The same pass then does the identical work for `agent_runs where status == "paused"`, except the agent
   projection is ADR-012's: `status: "failed"` with `phase: TIMED_OUT`, and the audit action is
   `agent.run.approval_expired`.

Consequences: a swept workflow run ends `timed_out` / `TIMED_OUT`, **never `rejected`** — a timeout is not
a denial. The sweep is bounded at 100 per collection per tick, so more than 100 simultaneously expired
paused runs need successive ticks (5 minutes each batch); nothing pages an operator about the backlog.

`REJECTED` is a first-class member of `RuntimePhase` (D2). `functions/src/workflows/status.ts` holds
`PHASE_STATUS` (`COMPLETED→completed`, `FAILED→failed`, `TIMED_OUT→timed_out`, `REJECTED→rejected`,
`CANCELLED→cancelled`, `AWAITING_APPROVAL→paused`) and `STATUS_PHASE` as its inverse, plus two
compile-time assertions (`EveryPhaseMapped`, `EveryStatusInvertible`) that fail `tsc` if a phase is added
without a mapping. `queued` and `running` are lifecycle-only and have no phase; `phaseForStatus("running")`
returns `null` and a unit test asserts it.

---

## 6. Triggers

### 6.1 Manual

`startWorkflowRun({ workflowId, inputs })`: org **contributor or owner**, published workflow, and the
`workflows.execute` entitlement. It loads `publishedVersionId` and executes the pinned graph. Timeout
300 s, 512 MiB, App Check required.

### 6.2 Schedule

`runScheduledWorkflows` runs **every 5 minutes** (540 s timeout, 512 MiB, no retry), scans at most 100
published workflows, and claims due ones inside a **Firestore transaction**:

1. skip if `nextRunAtMs > now` or `lockedUntilMs > now`;
2. require `publishedVersionId` and `orgId`;
3. advance `nextRunAt` by whole intervals until it is past `now` (bounded at 10 000 iterations; if the
   guard trips, set `next = now + interval`);
4. set `lockedUntil = now + 4 minutes`, `lastRunAt = now`;
5. execute the pinned version with `trigger { type: "schedule", id: workflowId }` and
   `createdBy: system:scheduler`.

The transaction is a real **per-workflow overlap claim across instances** — and since D4 it is a lease,
not a fixed four-minute window.

**Lease guarantee (D4).** After **every node completion** the runtime calls `deps.renewLease`, which
computes a target with `computeLeaseTarget({nowMs, startedAtMs, maxWallClockMs})`:

- `target = min(now + RUN_LEASE_MS, startedAt + maxWallClockMs)`, `RUN_LEASE_MS = 4 min`;
- inside a transaction it re-reads the workflow, and **only extends** `schedule.lockedUntilMs` when the
  new target is strictly greater than the stored one (monotonic; a stale writer cannot shorten a lease);
- `target <= now` returns `null` and writes nothing — the moment the run's own wall-clock budget is spent,
  the lease stops being renewed, so the lease can never outlive the budget.

`shouldStartScheduledRun({nextRunAtMs, lockedUntilMs, nowMs})` is the single predicate used both for the
pre-scan and again inside the claim transaction: a tick starts a run only when it is due **and no live
lease exists**. A live lease means the tick **skips** the workflow — it never queues a duplicate interval.
`SCHEDULER_INTERVAL_MS = 5 min` > `RUN_LEASE_MS = 4 min`, so an unrenewed (crashed) lease is always gone
before the next tick.

If a renewal throws, `afterNode` catches it and ends the run `FAILED / SYNC_FAILED` rather than continuing
to execute under a lease the scheduler may re-issue. A checkpoint write failure takes the same path.

**Residual risk.** The lease is renewed by the *running instance*; if the instance dies between two
nodes, nothing renews it and the lease simply expires after up to 4 minutes — correct, but it means the
last ≤ 4 minutes of a crashed run's work is abandoned, not resumed. Two executors of the same interval
cannot overlap while heartbeats land, but a stop-the-world pause **longer than 4 minutes inside one node**
(a slow model call) lets the lease expire mid-node, and the next tick may start the next interval. There
is no per-node watchdog beyond the registry's `timeoutMs`, and no queue-level worker claim. Convergence
is on the schedule document, not on the run.

### 6.3 Webhook

`workflowWebhook` is an HTTPS endpoint.

| Condition | Response |
|---|---|
| not POST | **405** `AUTH_DENIED` |
| `AURELITH_WORKFLOW_WEBHOOK_SECRET` absent | **503** `INTEGRATION_UNAVAILABLE`, `missingEnv: "AURELITH_WORKFLOW_WEBHOOK_SECRET"` |
| workflow not found | **404** `DOCUMENT_INVALID` |
| signature invalid | **401** `INTEGRATION_AUTH_FAILED` |
| `x-idempotency-key` missing or < 8 chars | **400** `DOCUMENT_INVALID` |
| published version missing | **500** `INTERNAL_ERROR` |
| duplicate idempotency key | **200** `{ received: true, duplicate: true, runId }` |
| accepted | **200** with the new run |

Signature: `x-aurelith-signature: t=<seconds>,v1=<hex>[,v1=…]`, HMAC-SHA256 over
`` `${t}.${rawBody}` ``, constant-time comparison, multi-`v1` accepted, ±300 s. It reuses the fiat
`verifyStripeSignature` implementation. A per-workflow `secretRef` is declared in config but **not
implemented**: one deployment secret protects all webhook triggers.

---

## 7. Callable surface

| Callable | Input | Authz | Timeout |
|---|---|---|---|
| `validateWorkflow` | `{ orgId, definition: unknown }` | any member | 20 s |
| `publishWorkflow` | `{ workflowId }` | org owner/admin | 60 s |
| `startWorkflowRun` | `{ workflowId, inputs?: Record<string,unknown> }` | contributor/owner + `workflows.execute` | 300 s, 512 MiB |
| `approveWorkflowStep` | `{ runId, nodeId, decision: "approve"\|"deny", note?: ≤500 }` | org owner/admin | 300 s, 512 MiB |
| `cancelWorkflowRun` | `{ runId, reason?: ≤500 }` | any member of the org | 30 s |

All five require a verified ID token and App Check. Cancellation is idempotent on terminal runs
(`alreadyTerminal: true`).

---

## 8. Run lifecycle

```mermaid
stateDiagram-v2
    [*] --> queued: run created, version pinned
    queued --> running: first execution pass
    running --> running: node succeeds / next active node
    running --> paused: approval.human reached, phase=AWAITING_APPROVAL
    paused --> running: approveWorkflowStep approve — checkpoint resume
    paused --> rejected: deny, errorCode=AGENT_PERMISSION_DENIED
    paused --> timed_out: approval TTL passed, errorCode=AGENT_TIMEOUT
    running --> completed: all active paths reach output.return
    running --> failed: fail_run, SYNC_FAILED or exhausted error route
    running --> timed_out: step limit, wall clock or node timeout
    running --> rejected: human denial of a resumed gate
    running --> cancelled: cancelWorkflowRun
    paused --> cancelled: cancelWorkflowRun
    completed --> [*]
    failed --> [*]
    timed_out --> [*]
    rejected --> [*]
    cancelled --> [*]
```

### 8.1 Schedule → run → approval → resume

```mermaid
sequenceDiagram
    autonumber
    participant S as runScheduledWorkflows (03:00 cron, 5-min tick)
    participant F as Firestore
    participant R as executeWorkflowGraph
    participant A as approval.human
    participant N as createNotification
    participant U as Org owner / admin

    S->>F: scan published workflows (limit 100)
    S->>F: transaction: nextRunAt due? lockedUntil expired?
    alt not due or locked
        F-->>S: skip
    else claimed
        F->>F: advance nextRunAt; lockedUntil=now+4min
        S->>R: execute pinned workflowVersionId
        R->>R: topological order; skip already-succeeded checkpoints
        R->>A: approval node reached
        A-->>R: park, approvalId, phase=AWAITING_APPROVAL
        R-->>S: result with pendingApproval
        S->>F: run status=paused + approvals[] + nodeStates
        S->>N: approval_requested (idempotent ntf_<hash>)
        N-->>U: in-app (+ email if preference allows)
        U->>F: approveWorkflowStep(runId,nodeId,decision=approve)
        F->>F: mark approval approved; repeat calls return duplicate=true
        F->>R: resume with existing nodeStates + approvedNodes
        R->>R: trigger and succeeded nodes skipped; successors reactivated
        R-->>F: COMPLETED or FAILED/TIMED_OUT
    end
```

---

## 9. Honest gaps

| Gap | Reality / consequence |
|---|---|
| **No live model call in tests** | `VertexModelProvider` exists; `disabled` raises `ConfigurationError` naming `AURELITH_MODEL_PROVIDER`. Tests inject a provider. No end-to-end generation against Gemini was run here |
| **Lease is renewed, not owned** | the lease is extended after each node completion and capped at `startedAt + maxWallClockMs`; it is not a worker claim. A node that blocks longer than `RUN_LEASE_MS` (4 min) lets the lease lapse mid-node, and a dead instance abandons up to 4 minutes of work instead of resuming it (§6.2) |
| **No loop nodes (v1)** | `logic.loop` is rejected as `unknown_node_type`; graphs are acyclic by validation |
| **No per-node cost accounting** | runs record `stepCount` and outputs, not per-node token/cost fields. `costMinor` is not written by this module |
| **Fan-out ceiling is 8** | `MAX_PARALLEL = 8` in validation *and* runtime (X8). Larger graphs must be split; there is no queue that would let 16 regions run on a bigger instance |
| **`integration.http` needs a host allowlist** | X1 writes `allowedHosts` at connect (adapter defaults merged, admin list validated, ≤20, hostname-only); an `http` connector whose list resolves empty refuses at connect (`allowlist_required`), and a node pointing at a host outside the list fails `INTEGRATION_UNAVAILABLE` at execution |
| **Approval sweep is bounded** | 100 paused runs per collection per tick, no backpressure signal and no alert when the backlog exceeds it; a run's own `maxWallClockMs` is not involved in the sweep's decision |
| **Per-workflow webhook secret** | `secretRef` is accepted by config but the handler uses one deployment secret for every workflow |
| **No exactly-once external effects** | resume skips succeeded nodes, but a failed external side effect can repeat if the target has no idempotency key |

---

## 10. Evidence

Three canonical artifacts, all produced by `functions/scripts/run-with-log.mjs` (so each ends with a
`# finished` timestamp and a recorded `# exit`). Ad-hoc redirect captures are no longer cited (X9).

| Suite | Artifact | Observed |
|---|---|---|
| unit | `functions/test-results/unit.log` | **440 tests / 30 files passed**, `# exit: 0` |
| rules | `functions/test-results/rules.log` | **104 tests / 2 files passed**, `# exit: 0` |
| integration | `functions/test-results/integration.log` | **129 tests / 11 files passed**, `# exit: 0` |

Workflow-specific test sources inside those suites:

- `functions/test/unit/workflow-engine.test.ts` — validation, condition language, runtime semantics.
- `functions/test/unit/workflow-parallel.test.ts` — D1 fan-out bounds/abort/checkpoint, D2 phase↔status
  bijection, D4 lease heartbeat arithmetic.
- `functions/test/integration/workflows.integration.test.ts` — publish, execute, approval resume/deny,
  cancel, entitlement and non-member denial, and the `workflow.run.approval_expired` audit event.

`functions/test/unit/workflow-parallel.test.ts` also carries the compile-time exhaustiveness assertions
(`_EveryPhaseMapped`, `_EveryMappedStatusInverse`) that fail `tsc` if a phase is added without a mapping —
so `npm run typecheck`, not the test suite, is what enforces §5's bijection.
