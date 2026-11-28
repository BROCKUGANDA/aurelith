# AURELITH — Decisions (ADR log)

Architecture Decision Records, newest last. Format: Context → Decision → Consequences → Alternatives
rejected. Each entry records a decision **already taken in code**; the evidence column points at the
artifact that proves it, so a reader can check rather than trust.

Status vocabulary: `accepted` (in force), `accepted-with-drift` (in force, but the artifacts disagree —
see `PROJECT_STATE.md` §6), `superseded`.

| ADR | Title | Status | Date |
|---|---|---|---|
| 001 | pnpm workspace with `functions/` deliberately outside it | accepted | 2026-11-26 |
| 002 | Flat top-level Firestore collections with redundant `orgId` | accepted | 2026-11-26 |
| 003 | Firestore contract v1 is authoritative for frontend, functions and rules | accepted | 2026-11-26 |
| 004 | Usage metrics are server-authoritative; clients never meter | accepted | 2026-11-26 |
| 005 | No `hosting` block in `firebase.json` yet | accepted | 2026-11-26 |
| 006 | Glyph `paths` carry element markup, not bare `d` | accepted | 2026-11-26 |
| 007 | Flat top-level collections with redundant `orgId` — contract v1 | accepted | 2026-11-26 |
| 008 | Multi-role membership `roleIds[]` over scalar `roleId` | accepted | 2026-11-26 |
| 009 | One home per billing document; no mirror documents | accepted | 2026-11-26 |
| 010 | System roles are code, custom roles are documents | accepted | 2026-11-26 |
| 011 | Quota reservation lives in the period counter (no new collection) | accepted | 2026-11-26 |
| 012 | Internal `phase` vs persisted `status` mapping is normative | accepted | 2026-11-26 |
| 013 | Entitlement quota rides on the capability key (no separate token entitlement) | accepted | 2026-11-26 |
| 014 | Workflow runs persist their own eight-value status instead of ADR-012's six-value projection | accepted | 2026-11-26 |

---

## ADR-001 — pnpm workspace with `functions/` deliberately outside it

**Status:** accepted.

**Context.** The repository contains two deployables with different runtimes and lockfiles: a Next.js
app on a modern Node toolchain and a Cloud Functions package pinned to the Functions runtime
(`nodejs22`). Firebase's deploy tooling expects the functions directory to own its dependencies and
run its own predeploy build (`firebase.json` → `predeploy: npm --prefix functions run build`).

**Decision.** The pnpm workspace covers `apps/*` only — both `package.json` `workspaces` and
`pnpm-workspace.yaml` `packages` list exactly `["apps/*"]`. `functions/` is an independent npm package
with its own `package-lock.json`.

**Consequences.**
- Two package managers, two lockfiles, two CI installs. Accepted: the alternative (hoisting functions
  into the workspace) makes the Functions runtime depend on pnpm's symlink layout, which is not what
  the deployed runtime resolves.
- No shared `packages/*` package exists yet, so types and zod schemas are duplicated by convention.
  The divergence is real and observable: `zod@3.25.76` in functions vs `zod@4.6.7` in web.
- Root scripts never touch `functions/`; each side has its own `lint`/`typecheck`/`test`/`build`.

**Alternatives rejected.** Single pnpm workspace including functions (breaks the Functions runtime's
module resolution); npm workspaces at the root (loses pnpm's strict linking for the web app, and the
repo already standardises on pnpm 10.15.0 via `packageManager`).

---

## ADR-002 — Flat top-level Firestore collections with redundant `orgId`

**Status:** accepted — elaborate/confirmed by ADR-007, which settled the subset of collections that
stay org-scoped.

**Context.** Two layouts were viable: org-scoped subcollections
(`organizations/{orgId}/documents/{id}`) or flat top-level collections with an `orgId` field
(`documents/{id}` where the document itself carries `orgId`). Both can be secured. They differ in
query shape, path depth and rule style.

**Decision.** Flat top-level collections for everything except `memberships`, `roles`, `invitations`,
`policy`, `subscription`, `invoices`, `entitlements`, `usageCounters` and `messages`. **Every
org-owned document carries `orgId: string` as a field even when the path already implies the tenant**,
and `orgId` is immutable after create (`orgIdUnchanged()` in `firestore.rules`).

**Consequences.**
- Cross-org reporting queries become one collection query with an `orgId` filter instead of N
  per-tenant queries. Collection-group indexes are only needed for `messages` and `memberships`.
- Rules must be **field-based**, not path-based: `canReadOrgDoc(resource.data.orgId)` performs the
  membership lookup. A missing/incorrect `orgId` field is a security bug, so rules reject writes
  without it and forbid changing it.
- Path depth stays ≤ 3, which keeps document IDs short and avoids deep recursion in rules.
- Cost: one redundant field per document, and a rule surface that is easier to get wrong than a
  path-derived tenant. This is the trade the repository makes.

**Evidence.** `firestore.rules` (`canReadOrgDoc`, `orgIdUnchanged`, `noPrivilegedFields`);
`docs/DATABASE.md` §1–§2; `firestore.indexes.json` (24 indexes, `queryScope: COLLECTION`).

**Alternatives rejected.** Pure org-scoped subcollections (cross-tenant analytics becomes N queries,
and the rules for a nested write still need the org id from the path). Path-only tenancy with no
field (makes collection-group queries impossible and forces a `get()` per document to prove
membership).

---

## ADR-003 — Firestore contract v1 is authoritative for frontend, functions and rules

**Status:** accepted. The six drifts this ADR originally carried (D-1…D-6) were **ruled** and the
contract was revised to Rev 1.1 as the target state; see ADR-007…ADR-010 and `PROJECT_STATE.md` §6.

**Context.** The data model was being described in three places (docs, rules, functions) and they
diverged. A single canonical statement of paths and fields is required so that a client, a callable
and a rule can be reviewed against the same page.

**Decision.** `docs/DATABASE.md` is **Contract v1**, marked *canonical for frontend, functions and
rules*. A query, rule or index that disagrees with it is a defect **in that artifact**, and a change to
the layout is a contract change (version bump, migration note, index review).

**Consequences.**
- One page to review against; one place to bump when a collection is added.
- **The contract is currently behind the code.** Six drifts are recorded in `PROJECT_STATE.md` §6
  (D-1…D-6): `invoices`/`entitlements` are top-level in rules but nested in the contract; a `teams`
  subcollection exists in rules only; membership carries a scalar `roleId` (`owner|admin|member`)
  while the contract specifies `roleIds: string[]` with `org.*` keys; storage paths differ; the index
  count is 24 in code vs 20 specified.
- **Until D-1…D-6 are reconciled, code is the operative truth for anything security-relevant**, because
  the rules are what actually runs. The reconciliation is a documentation task, not a code change —
  unless review concludes the rules are wrong, in which case it becomes a rules change with tests
  (which cannot run — `BLOCKERS.md` B-1).

**Evidence.** `docs/DATABASE.md` header; `firestore.rules` lines 46, 130, 313, 317; `storage.rules`
lines 5–8.

**Alternatives rejected.** Rules-as-contract (rules cannot express field types or index requirements);
per-consumer contracts (this is how the three artifacts diverged in the first place).

---

## ADR-004 — Usage metrics are server-authoritative; clients never meter

**Status:** accepted.

**Context.** Token counts, run counts and storage bytes drive quota enforcement and invoicing. They can
be produced by the client (which knows what it requested), by the provider (authoritative but
asynchronous and sometimes absent), or by the server (which sees both).

**Decision.** `usage_events` is written **only by the server**, append-only, with a `dedupeKey` that
makes at-least-once delivery exactly-once for accounting. Clients cannot write the collection at all
(`firestore.rules` denies writes to `usage_events`). Quota checks read the ledger/counters server-side;
`organizations/{orgId}/usageCounters` is a derived projection, and any disagreement with the event sum
is recorded as `drift` rather than silently corrected.

**Consequences.**
- A client cannot inflate or suppress its own usage, and a retry cannot double-bill.
- Counters can lag; a quota decision may therefore be made against a slightly stale number. Accepted:
  the alternative (client-reported usage) is trivially forgeable.
- Cost attribution must freeze the price at execution time (`inference_executions.costMinor`), never
  recompute from a mutable price table at report time.
- The projection needs a reconciliation job; until it exists, `drift` is unbounded in theory and zero in
  practice only because volumes are zero.

**Evidence.** `firestore.rules` `usage_events` (deny writes, line 294); `functions/src/lib/usage-ledger.ts`
(`currentPeriod`, `usageEventId` at lines 51 and 58); `functions/src/modules/usage.ts`.

**Alternatives rejected.** Client-reported usage with server sampling (forgeable); provider-reported
usage only (provider-dependent, and local inference has no provider).

---

## ADR-005 — No `hosting` block in `firebase.json` yet

**Status:** accepted.

**Context.** The web app is a Next.js App Router application that will need either static export +
Hosting rewrites, or an SSR backend (Cloud Functions/Cloud Run) fronted by Hosting. Choosing now would
lock the deploy shape before the app's rendering strategy is settled — and several routes are still
static shells.

**Decision.** `firebase.json` contains `functions`, `firestore`, `storage` and `emulators`, and
**deliberately no `hosting` block**. Nothing deploys the web app today.

**Consequences.**
- No accidental "deploy the wrong shape" — a deploy of the web app is impossible until the block exists.
- `RELEASE_STATUS.md` records that staging is blocked on this decision plus B-2 and B-6.
- The eventual choice (static export vs SSR backend) must be recorded as a new ADR that supersedes this
  one, with the region and rewrites named. Do not add a `hosting` block without that ADR.

**Evidence.** `firebase.json` (no `hosting` key); emulator ports auth 9099 / firestore 8080 /
storage 9199 / functions 5001 / ui 4000.

**Alternatives rejected.** Adding `hosting` with `frameworksBackend` now (commits to SSR and a region
before a single route needs it); adding a static export now (would force disabling server features that
the inference streaming path will need).

---

## ADR-006 — Glyph `paths` carry element markup, not bare `d`

**Status:** accepted.

**Context.** `brand-assets/glyphs/manifest.json` needs a machine-readable representation of each glyph
so that `glyph-components.tsx` can be generated and so that a designer can diff artwork. The obvious
schema is a `paths: string[]` of SVG `d` attributes.

**Decision.** `paths` is an **ordered array of serialised drawing-element markup** (`<path …/>`,
`<circle …/>`, `<rect …/>`, `<ellipse …/>`), not bare `d` strings.

**Consequences.**
- Geometrically faithful: the glyph set uses `circle`, `rect` and `ellipse` primitives (for example
  `memory` uses a rect plus eight pins; `database` an ellipse plus two paths). A `d`-only schema would
  silently drop those elements and the generated React components would render the wrong icons.
- The manifest stays a faithful mirror of the SVGs, so a `git diff` of artwork shows up as a diff of
  markup.
- Cost: consumers must parse markup rather than read a path list. Acceptable — the only consumer is the
  generator, and the generated module is what applications import.

**Evidence.** `brand-assets/glyphs/manifest.json` (50 entries); `brand-assets/glyph-components.tsx`
(50 components, `tsc` strict-clean); `brand-assets/README.md` §8.

**Alternatives rejected.** `d`-only (loses primitives); full SVG strings per glyph (duplicates the
`<svg>` wrapper and mixes presentation attributes into data); storing runtime JSX (unreviewable in a
diff).

---

## ADR-007 — Flat top-level collections with redundant `orgId` — contract v1

**Status:** accepted. **Elaborates** ADR-002 (which remains the original decision record); this entry
records the *ruling* that settled the drift between the contract and the deployed rules.

**Context.** Rev 1.0 of `docs/DATABASE.md` described a hybrid: most collections top-level with an
`orgId` field, but billing and entitlements nested under `organizations/{orgId}`. The deployed
`firestore.rules` put them at the top level. Two shapes for the same data means two truths; every
consumer had to know which one to read, and the nested duplicates could only be kept correct by a
dual write.

**Decision.** **Every collection is top-level except the six org subcollections that need the parent
identity to authorize a read** (`memberships`, `roles`, `invitations`, `policy`, `teams`,
`usageCounters`) and `messages` under a conversation. Every org-owned document carries `orgId` as a
field regardless of its path, and `orgId` is immutable after create. Additions made by this ruling:
`organizations/{orgId}/teams/{teamId}` is part of the contract; the org-scoped billing and entitlement
duplicates are removed.

**Consequences.**
- One query shape for cross-tenant reporting: a collection query filtered on `orgId`. No per-tenant
  fan-out, no collection-group index except for `messages`.
- Rules must be **field-based** (`canReadOrgDoc(resource.data.orgId)`), so a missing or mutable `orgId`
  is a security bug rather than a cosmetic one. Rules reject writes without it and forbid changing it.
- Path depth stays ≤ 3, which keeps rule evaluation and document ids simple.
- Cost: one redundant field per document, and rule correctness now depends on a field that a client
  must not be able to set arbitrarily.

**Reversal cost.** **High.** Nesting a collection later means: rewriting every rule for it, adding a
`get()` to every descendant check, re-issuing every index (collection-group instead of collection),
migrating documents, and changing every query. Cheaper to fix a wrong field now than a wrong path later
— which is exactly why the ruling went this way.

**Evidence.** `docs/DATABASE.md` §1–§2 (Rev 1.1); `firestore.rules` (`canReadOrgDoc`, `orgIdUnchanged`).

---

## ADR-008 — Multi-role membership `roleIds[]` over scalar `roleId`

**Status:** accepted. **Code changes, not the contract.**

**Context.** `firestore.rules` read a scalar `membership.roleId` with values `owner | admin | member`.
The contract specified `roleIds: string[]` with namespaced keys (`org.owner`, `org.admin`, …). A scalar
makes "billing manager who is also a member" impossible without inventing composite roles, and
`owner|admin|member` collides conceptually with `project.editor|project.viewer`.

**Decision.** Membership carries **`roleIds: string[]`**. System role keys are exactly `org.owner`,
`org.admin`, `org.member`, `org.billing`, `project.editor`, `project.viewer`, defined in `SYSTEM_ROLES`
in code and never as documents (ADR-010). Invariants:

1. **Authorization is the union** of the permissions of every role held. No deny-wins, no precedence
   ladder — a role never subtracts.
2. **At least one role is required**; an empty `roleIds` is rejected at write time.
3. **`org.owner` is unique per org**, enforced by the last-owner invariant (the last owner cannot be
   removed or demoted).
4. **Rules evaluate `roleIds.hasAny([...])`** — never a scalar comparison, never `roleId`.

**Consequences.**
- A user can hold `org.billing` without admin rights, which is the actual enterprise requirement.
- The `memberships(roleId)` index is replaced by an array-contains index on `roleIds`; until the
  backend lands both, queries by role use the old index (see `docs/DATABASE.md` §4.2).
- Every rule and callable that branched on `roleId` changes shape; `hasRole()` takes a list and returns
  true for any match.
- More permissive by construction: adding a role can only add permissions. That is intentional and is
  why granting a role is audited.

**Reversal cost.** **Medium.** Reverting to a scalar requires collapsing multi-role memberships
(lossy — you must pick a winner per member), rewriting every `hasAny` predicate, and re-indexing
`memberships`. The lossy collapse is the reason the scalar is not considered again.

**Evidence.** `docs/DATABASE.md` §3.2, §3.2.1, §6.1; target rules evaluate `roleIds.hasAny`.

---

## ADR-009 — One home per billing document; no mirror documents

**Status:** accepted.

**Context.** Rev 1.0 kept an org-scoped `subscription` document *and* a top-level
`subscriptions/{subscriptionId}` collection, with the org-scoped one described as the single-tenant
read path. `invoices` and `entitlements` had the same split. Two homes for money data guarantees a
divergence, and the divergence fails in the two worst directions: a paying customer locked out, or a
free entitlement granted.

**Decision.** **A document lives in exactly one collection.** `subscriptions`, `invoices` and
`entitlements` are top-level only, each carries `orgId`, and each is written by exactly one context
(Billing / Payments / Entitlements respectively). A projection is a **field** on the owning document or
a derived aggregate — never a second document that must be kept in sync. The org-scoped duplicates are
removed from the contract.

**Consequences.**
- No reconciliation job is needed to keep two copies in agreement, because there is only one copy.
- Reads are all collection queries filtered by `orgId` (served by the indexes in §4).
- Delegation of authority is explicit: only Entitlements writes `entitlements`, only Billing writes
  `subscriptions`/`invoices`. A feature that wants to change an entitlement calls Entitlements; it does
  not write the collection.
- Cost: a single-tenant UI still pays for a filtered query rather than a document get. Negligible, and
  cheaper than a divergence bug.
- Migration: pre-production only. No customer data exists, so the duplicates are deleted and fixtures
  moved in the same change (`docs/DATABASE.md` §1 note 5).

**Reversal cost.** **Low technically, unacceptable commercially.** Re-introducing a mirror would take a
day of code and a week of reconciliation bugs; the failure mode is a billing dispute with no single
source of truth to adjudicate it. Not reversible without new operational controls.

**Evidence.** `docs/DATABASE.md` §1 note 4, §3.16, §3.18; rules deny all client writes to the three
collections.

---

## ADR-010 — System roles are code, custom roles are documents

**Status:** accepted.

**Context.** Roles could be global documents (`/roles/{roleId}`), per-org documents, or constants. A
mutable global role collection is a privilege-escalation surface: whoever can write it can grant
themselves anything, and a "small fix" to a role silently changes access for every tenant at once.

**Decision.** **System roles are code** — `SYSTEM_ROLES` in `functions/src/lib/**`, immutable by
construction, reviewable in a diff, and identical in every environment. **Custom roles are documents**
at `organizations/{orgId}/roles/{roleId}` with keys namespaced `custom.<slug>` so they can never collide
with a system key. Every `permissionKeys` entry must exist in the global `permissions` catalog.

**Consequences.**
- A privilege change is a code change with a review, a test and a deploy — not a database edit.
- There is no global mutable role collection to protect, which removes an entire class of escalation.
- Custom roles are tenant-scoped by path, so one tenant's role definition cannot affect another's.
- Cost: a new *system* role needs a deploy; that is the point. A new *custom* role does not.
- System role definitions can still drift from the docs; `SYSTEM_ROLES` is the single source, and the
  rules suite asserts the keys.

**Reversal cost.** **Medium.** Moving system roles into documents would require seeding every tenant,
building an escalation-safe write path (who may edit the roles that govern them?), and auditing every
change. The escalation design alone makes this not worth doing.

**Evidence.** `docs/DATABASE.md` §3.3 (custom roles only, `custom.*` namespace); `SYSTEM_ROLES` in code;
ADR-008 for the key list.

---

## ADR-011 — Quota reservation in the period counter (no new collection)

**Status:** accepted. Implemented in `functions/src/lib/usage-ledger.ts` (`reservedKey`,
`adjustReservationInTx`, `recordUsageInTx`) and `functions/src/modules/inference.ts`
(`evaluateQuota`, `reservationOutcome`).

**Context.** Metered inference must reserve tokens **before** the call and settle afterwards. The gate
needs `available = limit − committed − reserved` to be exact under concurrency; two concurrent begins
must not both see the same free budget. Two designs were available: a `reservations` collection with one
document per hold, or reservation keys inside the same period counter that already tracks committed
usage.

**Decision.** Reservations live **in the period counter**, as `reserved.<metric>` keys in the same flat
map as committed usage (`organizations/{orgId}` or `users/{uid}` → `usageCounters[period][…]`). The
gate reads that one document, computes `available`, increments the reservation, and creates the
execution document — **all in one transaction**. Reads and writes of these keys use explicit
`FieldPath` segments so a dotted metric (`inference.tokens`) stays one flat key instead of becoming a
nested map. Stale holds are released by a 15-minute scheduled sweep (`reconcileStaleReservations`),
because a hold that is never released is a permanent budget outage.

**Consequences.**
- **One document read is one consistent snapshot.** The gate cannot race: two begins on the same tenant
  contend on the same document, which is exactly the serialization we want (and is also a throughput
  ceiling for a single very hot tenant — accepted).
- No multi-collection transaction and no orphaned reservation documents to reconcile against a second
  shape.
- **The sweeping job is now load-bearing.** Without it, a crashed execution holds budget forever. It is
  scheduled, batched (100/tick) and audits each timeout through the normal completion path.
- **`FieldPath` is mandatory.** String dot-paths silently create a nested map and make the counter read
  as zero — a silent quota bypass. This is called out in `docs/DATABASE.md` §3.15.2 with the failure
  mode, and is the single most dangerous line of code in the meter.
- Derived views (`usage.summary`, `getUsageSummary`) read committed keys only and exclude reservations,
  so a user never sees "used" include tokens they have not spent.

**Reversal cost.** **Medium-high.** Moving holds to their own collection means a two-document
transaction per begin (still possible, but contention moves to the counter anyway because the limit is
there), a migration of every live hold, and a second reconciliation path. The current design is also
what makes `overReserved` computable from a single snapshot.

**Evidence.** `docs/DATABASE.md` §3.15; `functions/src/lib/usage-ledger.ts:67-130`;
`functions/src/modules/inference.ts` (`evaluateQuota`, `reservationOutcome`, `EXECUTION_TIMEOUT_MS`).

---

## ADR-012 — Internal `phase` vs persisted `status` mapping is normative

**Status:** accepted. Implemented in `functions/src/orchestration/state-machine.ts`
(`RUN_STATES`, `TRANSITIONS`, `persistedStatusFor`).

**Context.** The agent runtime has a fifteen-state machine with guards; dashboards, rules and the
contract already spoke a six-value `status` enum (`queued|running|paused|completed|failed|cancelled`).
Forcing one to absorb the other would either lose execution detail or break every existing consumer.

**Decision.** **Persist both.** `phase` carries the internal state and is **authoritative**; `status` is
a pure projection written in the same update. The mapping is normative and lossless *because* `phase`
is retained:

| phase | status |
|---|---|
| `CREATED`, `VALIDATING`, `CLASSIFYING`, `POLICY_CHECK`, `PLANNING` | `queued` |
| `EXECUTING`, `VERIFYING` | `running` |
| `AWAITING_APPROVAL`, `PAUSED`, `REQUIRES_REAUTH` | `paused` |
| `COMPLETED` | `completed` |
| `FAILED`, `REJECTED`, `TIMED_OUT` | `failed` |
| `CANCELLED` | `cancelled` |

Guards are part of the contract: `COMPLETED` requires `verifierPassed`; resuming from
`AWAITING_APPROVAL` requires `approvalGranted`; resuming from `REQUIRES_REAUTH` requires
`reauthCompleted`; an absent signal fails closed. Terminal phases have no outgoing edges, so a terminal
run cannot be reopened even by a buggy caller (`assertTransition` refuses).

**Consequences.**
- `REJECTED → failed`, `TIMED_OUT → failed` and `REQUIRES_REAUTH → paused` are the three lossy
  projections. They are acceptable **only** because `phase` is on the same document — a writer that sets
  `status` without `phase` is a defect.
- Clients must read `phase` for UI decisions: `paused` covers three situations that need three different
  screens (approval, pause, re-auth).
- Two fields in one write: cheap, and the alternative (deriving one from the other at read time) puts the
  state machine in every consumer.
- A future planner can plug into `CLASSIFYING`/`PLANNING` without widening the persisted enum.

**Reversal cost.** **Low to revert the plumbing, high to revert the meaning.** Collapsing to `status`
only loses the execution detail and makes `paused` ambiguous; collapsing to `phase` only breaks every
dashboard, rule and contract that speaks the six-value enum. Keeping both is the cheap option; removing
`phase` after the fact would require a data backfill that cannot reconstruct which `failed` meant what.

**Evidence.** `docs/DATABASE.md` §3.10.1; `functions/src/orchestration/state-machine.ts:3-11,17-31,60+`;
`functions/src/modules/agent-runs.ts` (writes `status: persistedStatusFor(state), phase: state` together).

---

## ADR-013 — Entitlement quota rides on the capability key (no separate token entitlement)

**Status:** accepted. Implemented in `functions/src/billing/plans.ts` (`CANONICAL_ENTITLEMENT_KEYS`,
`PlanDefinition.quota`) and enforced by `functions/test/unit/plans.test.ts`.

**Context.** A metered plan needs two things: the *capability* (`intelligence.cloud`) and the *allowance*
(2 000 000 tokens). The earlier shape granted a second entitlement key (`inference.tokens.monthly`) to
carry the number. That created an alias problem: two names for one capability, a plan that could grant
one and forget the other, and a namespace (`inference.*`) that had to be retired later but could not be,
because deleting it would revoke live grants.

**Decision.** **The allowance rides on the capability key.** A plan declares
`quota: { key: CanonicalEntitlementKey, units: int }`, and the quota is written **onto the same
entitlement document** that gates the capability:

```json
{ "featureKey": "intelligence.cloud", "source": "plan",
  "quota": { "key": "intelligence.cloud", "units": 2000000 } }
```

`quota.key` must equal `featureKey`. There is no `inference.tokens.monthly` entitlement and no
`inference.*` entitlement key of any kind. The 16 canonical keys in `CANONICAL_ENTITLEMENT_KEYS` are the
only grantable set. `inference.tokens` survives **only** as a usage-metric label (a meter name), never
as a capability — the two namespaces are different and the docs say so in both places.

**Consequences.**
- **You cannot grant the capability without the meter, or the meter without the capability.** The class
  of bug "customer can call the API but has no budget" is structurally impossible.
- One grant document per capability; effective entitlements stay a simple fold over 16 keys.
- The regression test is cheap and permanent: `plans.test.ts` asserts every granted key is canonical and
  that no plan grants an `inference.*` key. A future alias cannot be reintroduced silently.
- Changing an allowance is a **plan** change (plan → entitlement write on settlement), not an entitlement
  edit — one place to look.
- Cost: a capability that needs two independent meters (e.g. tokens *and* storage under one key) cannot
  express both. If that is ever needed, `quota` becomes `quotas: [{key, units}]` — an additive change.

**Reversal cost.** **Low technically, medium operationally.** Re-introducing a separate token key means
re-creating the alias, backfilling every plan and grant, and living with two documents that must agree.
The alias-removal problem that motivated this ADR would return immediately.

**Evidence.** `docs/DATABASE.md` §3.18.1; `functions/src/billing/plans.ts:23-42,57,95-113`;
`functions/test/unit/plans.test.ts`.

---

## ADR-014 — Workflow runs persist their own eight-value status, not ADR-012's six-value projection

**Status:** accepted. Implemented in `functions/src/workflows/status.ts` (`PHASE_STATUS`,
`STATUS_PHASE`), `functions/src/workflows/types.ts` (`WORKFLOW_RUN_STATUS`) and
`functions/src/workflows/runtime.ts` (`RuntimePhase`).

**Context.** ADR-012 fixed the *agent* projection: six persisted statuses, three of which are
deliberately lossy (`REJECTED`, `TIMED_OUT` → `failed`; `REQUIRES_REAUTH` → `paused`) and acceptable only
because `phase` sits on the same document. The workflow engine then grew the same need for a distinct
terminal state and had a stricter constraint the agent engine did not: **`startedAt + maxWallClockMs` is a
user-visible budget**, and a run that stopped because the clock ran out is an operational signal that must
be queryable without reading `phase` on every row.

**Decision.** `workflow_runs` persists **eight** statuses — `queued`, `running`, `paused`, `completed`,
`failed`, `timed_out`, `rejected`, `cancelled` — and `PHASE_STATUS` is a **bijection** over the six
runtime phases plus two lifecycle-only statuses (`queued`, `running`, which map to no phase and for which
`phaseForStatus()` returns `null`). It is not the ADR-012 projection, and the two must not be unified by
collapsing workflow statuses back to six.

**Consequences.**
- A workflow query can filter `status == "timed_out"` without a second read; a dashboard can count denials
  (`rejected`) separately from crashes (`failed`).
- **Migration:** runs persisted as `status: "failed"` before D2 keep that value. Readers must treat
  `failed`, `timed_out` and `rejected` as terminal and must not infer a cause from `failed` alone. There is
  no backfill — the phase on those documents is still authoritative.
- The exhaustiveness is enforced, not documented: `EveryPhaseMapped` and `EveryStatusInvertible` are
  compile-time assertions in `status.ts`, so adding a phase without a mapping breaks `tsc`.
- Two projection policies now exist in one codebase. That is a real cost: a new consumer must know which
  module it is reading. The alternative — a shared enum with seven lossy values — was rejected because the
  workflow budget is externally observable and the agent state machine is not.

**Alternatives rejected.** (a) Reuse ADR-012's table verbatim: loses `timed_out`/`rejected` at the
persisted layer, forcing an index-hostile `phase` filter. (b) Add `timed_out`/`rejected` to the *agent*
enum too: rewrites a shipped state machine for no product need. (c) Derive status from phase at read time:
puts the state machine in every consumer.

**Reversal cost.** **Low.** One mapping table plus a migration for anything that filters on `failed`.
**Evidence.** `docs/WORKFLOWS.md` §1.3 and §5; `docs/DATABASE.md` §3.11;
`functions/test/unit/workflow-parallel.test.ts` (`maps every phase to exactly one status and back`);
`functions/test-results/unit.log` (440 tests / 30 files, `# exit: 0`).

---

## ADR-015 — Node 24.4.1 is the verified local and CI runtime

**Status:** accepted. `.nvmrc`, `.github/workflows/ci.yml` and `.github/workflows/deploy.yml` pin `24.4.1`.

**Context.** Node 26.7 triggered an Undici `invalid onError method` failure inside the Storage emulator's cross-service Firestore lookup. The same rules passed under the installed Node 24.4.1 runtime without weakening any rule.

**Decision.** Use Node 24.4.1 for local verification and CI. Cloud Functions retain their deployed `nodejs22` runtime.

**Evidence.** `functions/test-results/rules.log`: 129 tests / 2 files, `# exit: 0` under Node 24.4.1.

---

## ADR-016 — Definition, project and task writes are server-owned

**Status:** accepted. Direct client creates are denied for agents, workflows, projects and tasks.

**Context.** Client-side creation bypassed plan resource caps, task transition guards, idempotency and project ownership rules.

**Decision.** Create through authenticated callables. Firestore rules permit reads and narrowly constrained updates only. Agent/workflow caps are counted transactionally while locking the organization document; task/project mutations use guarded server transitions and optimistic versions.

**Evidence.** `functions/src/modules/{agent-definitions,workflow-definitions}.ts`; `functions/src/collaboration/{tasks,projects}.ts`; `firestore.rules`; resource-gate and task integration suites.

---

## ADR-017 — Organization inference policy is versioned and fails closed

**Status:** accepted. Policy lives at `organizations/{orgId}/policy/current`.

**Context.** Execution mode, model/provider, residency and retention controls existed only as UI or documentation. They were not an enforceable server boundary.

**Decision.** Store draft and published policy snapshots with optimistic versions and audit. `beginInferenceExecution` evaluates the published policy before quota or execution creation. Missing, disabled or invalid policy refuses the request.

**Evidence.** `functions/src/modules/policies.ts`; `functions/src/modules/inference.ts`; policy unit/integration suites.

## 2026-11-27 — Full-stack audit decisions

- **Browser inference billing floor:** browser provider usage cannot be independently attested by the server. Successful runs bill at least the server-authorized reservation, capped at live quota availability; provider-reported usage may increase but never reduce the charge.
- **Server-owned security fields:** clients cannot directly mutate custom roles, organization policy, integrations, model profiles or workflow definitions. Callables retain validation, optimistic versioning and audit responsibilities.
- **Organization MFA:** `requireMfa` is optional for backward compatibility and defaults false. Published enforcement checks recent Firebase second-factor claims in callables and Firestore content rules while leaving policy discovery readable.
- **Payment evidence:** intents carry `subscription` or `plan_change` purpose. Plan-change evidence is consumed atomically once; subscription settlement cannot be reused as an upgrade receipt.
- **Approval claims:** workflow and agent approvals use compare-and-set transitions before side effects resume. Competing decisions return the persisted verdict instead of executing twice.
- **Shared knowledge deletion:** account deletion anonymizes organization-owned document attribution and retains chunks/citations. Only explicitly personal documents are deleted.
- **Release evidence:** production deployment requires successful CI, fail-closed HTTPS/Firebase/App Check configuration, backend-first deployment, authenticated smoke and a recorded observation window.

---

## ADR-018 — Hybrid inference uses the Firebase AI Logic SDK as the execution layer

**Status:** accepted. Implemented in `apps/web/src/lib/inference/sdk-hybrid-adapter.ts` and wired as the default cloud-side adapter in `hybrid-client.ts`.

**Context.** The #BuildHybridAI brief requires the Firebase AI Logic hybrid inference SDK (`InferenceMode`, `initializeDeviceModel`, `inferenceSource`). AURELITH's router already made target decisions from capability, entitlement, org policy and budget, and its two adapters (`LocalInferenceAdapter` over Chrome's Prompt API and `FirebaseCloudAdapter`) reproduced hybrid behavior without the SDK's mode API. That left a criteria gap and duplicated fallback logic.

**Decision.** Keep the router as the *governance* layer and use the SDK as the *execution* layer. `SdkHybridAdapter` creates one `GenerativeModel` with an SDK `InferenceMode` derived from the router-approved ladder: a primary target with an allowed alternate maps to `PREFER_ON_DEVICE` / `PREFER_IN_CLOUD`; a pinned or fallback attempt maps to `ONLY_ON_DEVICE` / `ONLY_IN_CLOUD`. The SDK therefore cannot select a target policy has not allowed. `initializeDeviceModel()` is invoked from the send-button user gesture. Provenance comes from `response.inferenceSource`; on-device responses report `tokenUsage: null` because the Prompt API exposes no counts.

**Consequences.**
- Official SDK hybrid inference is imported and called at runtime, satisfying the brief's explicit API requirement while preserving tenant policy, entitlements, cancellation and metering.
- A local-target execution is now metered as `local`, not `hybrid`. The server maps `hybrid` to the cloud entitlement quota, so the old mapping refused legitimate on-device runs when cloud budget was exhausted.
- The standalone `FirebaseCloudAdapter` remains exported for callers that need a cloud-only path; it is no longer the client default.

**Evidence.** `sdk-hybrid-adapter.test.ts` (mode mapping, `inferenceSource` provenance, null on-device tokens, initialization dedupe/retry) and `egress.test.ts` (meter mode follows the executing target).
