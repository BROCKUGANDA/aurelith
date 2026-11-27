# AURELITH — Data Model (Firestore)

**Contract v1 — canonical for frontend, functions and rules**

**Rev 1.5.2 — 2026-11-26, turn 17.** Entitlement enforcement and its accounting:

1. `organizations.knowledgeStorageBytes` added (§3.2) — server-written MiB accounting reserved by
   `reserveKnowledgeStorageBytes` under `knowledge.storage`.
2. `documents.status` gains `entitlement_limited`, and `ocr` gains
   `{status:"entitlement_denied", key:"documents.advanced"}` (§3.7).
3. New §3.18.3 points at the enforcement map in `docs/COMMERCE.md` §2.3: nine keys, their callables, and
   the absent-key behaviour; the invariant is new-capability-only, never freezing stored data.

Rev 1.5.1 — 2026-11-26, turn 16. Additive multimodal slice and a correction to document status
semantics:

1. `documents.kind` gains `image` and `video`; `documents` gains `title`, `contentType`,
   `processedBy`, `width`/`height`, `ocr`, `durationMs`, `analysis`, `chunkCount`, `indexedAt`,
   `failureReason` (§3.7).
2. **`status: "indexed"` means "chunks were written", not "every chunk is embedded".** Embedding state
   lives on `knowledge_indexes.status` (`ready` vs `pending_embeddings`) and on each chunk's
   `embedding`. Corrected in §3.7; the earlier wording was wrong.
3. `ocr` has four shapes (`extracted` / `empty` / `unavailable` / `failed`) and `analysis` is
   `{status:"unsupported", reason:"frame_extraction_not_implemented"}` for video (§3.7).
4. `model_profiles` is restated as org configuration, **not** an availability catalogue; the code
   registry in `functions/src/models/registry.ts` is authoritative for routing (§3.13).

Rev 1.5 — 2026-11-26, turn 15. Synced to the SSO vertical, the platform-admin surface, the abuse
controls and the B7 digest-marker move. Change list (every field name read from source):

1. New server-only collections: `rate_limits` (§3.23), `abuse_flags` (§3.23), `sso_states` (§3.24),
   `sso_configs` (§3.24), `integrations`-adjacent `integration_states`/`integration_deliveries` were
   already in Rev 1.4 and are unchanged.
2. `digest_markers/{markerId}` is now its **own** collection (§3.19.1). The digest marker is no longer
   a `notifications` document — that was the pre-B7 shape.
3. `platform_incidents` and `platform_config` documented for the first time (§3.21.1–§3.21.2), with the
   reserved `platform_config/model_providers` document.
4. `deletion_tombstones` corrected: two payload shapes (`uidHash` for accounts, `orgIdHash` for orgs),
   both `{…Hash, deletedAtMs, counts}`, doc id = first 32 hex of the hash. The earlier `{orgId, deletedAt}`
   shape did not match `privacy/deletion.ts` / `privacy/org-deletion.ts`.
5. `organizations.domainClaims` corrected from `array<map>` to a **map keyed by domain**
   (`{ "<domain>": { verified, verifiedAtMs? } }`). Code indexes it by domain
   (`domainClaims[domain]`); an array could never satisfy that read. `sso.provider` is `oidc` only —
   SAML is out of scope.
6. `organizations.pendingDeletion` + `invitationsSuspended` documented (§3.2); they are written by
   `requestOrgDeletion` / cleared by `cancelOrgDeletion`.
7. Custom-role shape restated from source (`custom.<slug>`, `permissionKeys`, `system: false`) and the
   in-use deletion refusal (§3.3). Invitation `projectIds` (≤50, org-scoped, re-validated at acceptance)
   and `resendCount` documented (§3.2.1).
8. `voice_consents` is **shipped** (§3.25) together with the voice callables and the
   `orgs/{orgId}/voice/{fileName}` storage prefix. It has no Firestore rules block (server-only by
   global deny) and no retention sweep.

Rev 1.4 — 2026-11-26, turn 14. Synced to the search, push/digest, event-delivery and native-SOL work,
and to the X1–X9 review fixes. Changes:

1. `users.devices` is the **FCM token list** (`{token, platform, lastSeenAtMs}`, cap 25), not the v1
   session list; `users.digestSentAt` added (§3.1).
2. `collections.shares` final shape: one key per grant, `user_<uid>` **or** `team_<teamId>`, resolved at
   read time. `teamShares` and the per-member expansion are gone (§3.6).
3. `integrations.allowedHosts` is now **written** at connect (validated, adapter defaults merged) and
   `integrations.events[]` was added for webhook subscriptions (§3.12).
4. `integration_states/health_cursor` and the now-**written** `integration_deliveries` (§3.12.1–2).
5. `payment_intents` native-SOL fields: `tokenAddress: null`, `assetDecimals: 9`, `asset: "SOL"` (§3.17).
6. `notifications` gains the digest marker document (`kind: "digest"`, `readAt` set) (§3.19).
7. Search adds **no collection**; its scan bounds and permission model are recorded in §3.22.

Rev 1.3 — 2026-11-26, turn 13. Synced to `functions/src/integrations/*`, `collaboration/shares.ts`,
`privacy/{legal-hold,org-deletion}.ts` and the workflow runtime corrections D1–D4. Changes in this rev:

1. `integrations/{integrationId}` rewritten to the shipped shape (`provider`, `secretRef`,
   `capabilities`, `config`, `providerRef`, `identityRef`, breaker fields) — the old
   `kind`/`credentialRef`/`scopes`/`revoked` row was specification, not code. New §3.12.
2. Two server-only collections added: `integration_states` (§3.12.1) and `integration_deliveries`
   (§3.12.2, **declared, no writer**).
3. `collections.shares` is a **map** keyed `user_<uid>`, plus a sibling `teamShares` map (§3.6).
   DIFFERS from the v1 array shape — rules cannot iterate an array of maps.
4. `organizations.legalHold` / `users.legalHold` + the authoritative `legal_holds/{scope}_{id}`
   (§3.2), and `organizations.deletionProgress` written by the hard-delete job.
5. `workflow_runs.status` gained `timed_out` and `rejected`; `phase` lists all six runtime phases and is
   projected through `PHASE_STATUS` (§3.11).

Rev 1.2 — 2026-11-26 12:05 EAT. Synced to the **implemented** runtime
(`functions/src/orchestration/*`, `modules/inference.ts`, `lib/usage-ledger.ts`, `billing/plans.ts`):
agent-run phase machine, quota reservation in the period counter, entitlement quotas, and the
`usageCounters` shape correction from subcollection to a map field.

Rev 1.1 — 2026-11-26 11:55 EAT. Rulings **D-1 … D-6** applied. This document is the **target state**:
the backend is changing `firestore.rules`, `storage.rules` and `firestore.indexes.json` to match it.
Where §6 records drift, the drift is in the code and is being closed, not in this document.

Status: specification, and the **physical layout below is authoritative** for all consumers. If a
query, rule, or index in code disagrees with this document, the contract wins and the offending code
is the defect. Changes to this layout are contract changes: they require a version bump, a migration
note, and an index review (see `DEPLOYMENT.md` §5).

Firestore Native mode. All timestamps are `Timestamp` (server-generated unless stated). Money is
`int` minor units plus a `currency` string — never `float`. Ids are ULID strings (sortable,
non-enumerable) unless the collection is keyed by a Firebase UID or a period key.

Common fields on every document (omitted from the per-collection tables):

| Field | Type | Meaning |
|---|---|---|
| `schemaVersion` | `int` | bump on any breaking shape change; readers must tolerate N−1 |
| `createdAt` / `updatedAt` | `Timestamp` | `updatedAt` maintained by trigger, never by client |
| `createdBy` | `string` | uid or `system:<job>` |
| `orgId` | `string?` | **required on every org-owned document** (§2), redundant with the path by design |
| `deletedAt` | `Timestamp?` | soft-delete marker; hard delete is a scheduled job |

---

## 1. Physical layout

Top-level collections. Every org-owned document carries `orgId` as a **field in addition to** its
path — this is what makes collection-group and cross-project queries possible without path traversal.

```
users/{uid}
organizations/{orgId}
organizations/{orgId}/memberships/{uid}
organizations/{orgId}/roles/{roleKey}
organizations/{orgId}/invitations/{inviteId}
organizations/{orgId}/policy/{policyId}
organizations/{orgId}/teams/{teamId}
projects/{projectId}
conversations/{conversationId}
conversations/{conversationId}/messages/{messageId}
documents/{documentId}
collections/{collectionId}
knowledge_chunks/{chunkId}
knowledge_indexes/{indexId}
tasks/{taskId}
agents/{agentId}
agent_versions/{versionId}
agent_runs/{runId}
workflows/{workflowId}
workflow_versions/{versionId}
workflow_runs/{runId}
integrations/{integrationId}
integration_states/{stateId}          (server-only, §3.12.1)
integration_deliveries/{deliveryId}   (server-only, §3.12.2)
model_profiles/{modelId}
inference_executions/{executionId}
usage_events/{eventId}
subscriptions/{subscriptionId}
payment_intents/{intentId}
payment_transactions/{txId}
notifications/{notificationId}
digest_markers/{markerId}            (server-only, §3.19.1)
audit_events/{eventId}
legal_holds/{scope}_{id}            (authoritative hold record, §3.2)
deletion_tombstones/{sha256[:32]}   (hard-delete proof, account and org shapes, §3.2)
rate_limits/{u_<uid>|o_<orgId>}     (server-only token buckets, §3.23)
abuse_flags/{u_<uid>}               (server-only abuse flags, §3.23)
sso_configs/{orgId}                 (server-only, §3.24)
sso_states/{sst_<sha256[:32]>}      (server-only, §3.24)
voice_consents/{uid}               (server-only, §3.25)
platform_incidents/{incidentId}     (server-written, platform-admin read, §3.21.1)
platform_config/{key}               (callable-only, §3.21.2)

permissions/{permissionId}          (global catalog, read-only to clients)
platformAdmins/{uid}                (global, restricted)
```

Notes that are part of the contract:

1. **Only two collections are nested more than one level**: `memberships`, `roles`, `invitations`,
   `policy`, `teams` sit directly under `organizations/{orgId}`, and `messages` sits directly under
   `conversations/{conversationId}`. Everything else — including **billing** (`subscriptions`,
   `invoices`, `entitlements`) — is top-level and is scoped by the `orgId` field.
1a. **`usageCounters` is not a collection.** It is a **map field** on the tenant document
   (`organizations/{orgId}` or `users/{uid}`), keyed by period and then by metric (§3.15). Rev 1.1
   listed it as a subcollection; the runtime never created one — `usageCounterRef()` resolves to the
   org/user document and the counters are written with `FieldPath` segments. The subcollection entry is
   deleted, not deprecated: two shapes for one meter is how a quota gate silently reads zero.
2. **No subcollection exists below any top-level collection.** Per-run steps and approvals, user
   devices, local-model install state, notification preferences, domain claims, audit tombstones and
   break-glass sessions are **fields or array fields**, never subcollections (§3). This is a
   deliberate cap on path depth: three levels maximum, and only where the parent identity is needed
   to authorize the read.
3. `platformAdmins` is the only camelCase collection id (and `usageCounters` is a camelCase field name).
   This is intentional. Do not "normalise" either; a rename is a contract break.
4. **One home per document — no dual writes, no mirror documents.** `subscriptions`,
   `invoices` and `entitlements` live **only** at the top level and carry `orgId`. There is no
   org-scoped copy of any of them: the three org-scoped duplicates that Rev 1.0 carried (a
   `subscription`, an `invoices` and an `entitlements` subcollection under the org) are **removed** from
   the contract, and a grep for those paths must return zero. A projection is a **field** on
   the owning document or a derived aggregate — never a second document that has to be kept in sync.
   Rationale: two homes guarantee a divergence bug, and the divergence always shows up as either a
   free entitlement or a paying customer locked out. Each of these three collections is written by
   exactly one context (Billing / Payments / Entitlements) and read by everyone else.
5. **Migration note (pre-production only).** No customer data exists at Rev 1.1. The backend deletes
   the empty org-scoped duplicates, moves any fixture documents to the top-level collections, and
   drops the corresponding rule blocks in the same change. There is no data migration path for a
   deployed tenant because there is no deployed tenant; anyone who built against the nested paths
   against the Rev 1.0 document must move to the top-level collections now, not later.
6. `collections/{collectionId}` is the knowledge-collection collection. The name is unfortunate but
   fixed by the contract; do not alias it.
7. `organizations/{orgId}/teams/{teamId}` is org-scoped: tenancy is inherited from **both** the path and
   the `orgId` field, and teams exist only to group project access (§3.2.1). Permission resolution never
   flows through a team — it always flows through `memberships.roleIds` (ADR-008).

---

## 2. Tenant isolation rule (normative)

1. **Every org-owned document carries `orgId` as a string field**, even when the path already
   contains it. Collection-group queries and security rules both read the field; path-only tenancy is
   not queryable and not enforceable at the field level.
2. **`orgId` is immutable after create.** A write that changes `orgId` is rejected by rules and by
   the application layer. Moving a document between tenants is not an operation; it is a copy plus a
   delete, both audited.
3. **Membership is verified server-side on every read and write.** The verifier resolves
   `organizations/{orgId}/memberships/{uid}` for the authenticated uid and returns
   `{ roleIds, permissions, status }`. A missing, suspended or removed membership fails closed.
4. **A browser-supplied tenant id is never trusted.** `orgId` arriving in a URL, header, body or
   query is a *claim to be checked*, never authority. The server derives the tenant from (a) the
   requested resource's `orgId`, verified against the caller's membership set, or (b) exactly one
   active membership for single-tenant endpoints. Multi-org ambiguity without an explicit,
   authorized `orgId` is `AUTH_DENIED`.
5. **Security rules are the second line, not the first.** Application-layer authorization is
   primary; rules prevent the client SDK from bypassing it. Both must agree; rules tests are the
   regression gate.
6. **Deny by default.** Global deny at the database root, then explicit per-collection allows.
   `allow read: if request.auth != null` across a tenant collection is prohibited.
7. **Service-account access stays confined to Cloud Functions**, and each handler takes an explicit
   `orgId` guard. The admin SDK bypassing rules is not a licence to skip the guard.

Because top-level collections no longer encode the tenant in their path, rule predicates are now
**field-based**: `memberOf(resource.data.orgId)` for reads and
`memberOf(request.resource.data.orgId)` for writes, plus the immutability assertion above. This is
the single most important consequence of the flat layout and the most common way a rules regression
sneaks in.

---

## 3. Collections

### 3.1 Identity

`users/{uid}` — owned by Identity.

| Field | Type | Notes |
|---|---|---|
| `uid` | string | == doc id |
| `email` | string | lowercased |
| `emailVerified` | bool | mirrors auth token |
| `displayName` | string | |
| `photoUrl` | string? | |
| `locale` | string | BCP-47 |
| `timezone` | string | IANA |
| `mfa.enrolled` | bool | |
| `mfa.factors` | array<map> | `{ type: "totp"`\|`"webauthn", createdAt, label }` — **no secrets** |
| `sso.subject` | string? | IdP subject when SSO-provisioned |
| `defaultOrgId` | string? | last-used org |
| `preferences` | map | theme, reducedMotion override |
| `notificationPrefs` | map | keyed by category: `{ inApp, email, push, digest, quietHours }` — replaces the former `notificationPrefs` subcollection |
| `devices` | array<map> | **push tokens**: `{ token, platform: "web"\|"ios"\|"android", lastSeenAtMs }` — capped at **25**, most-recently-seen first; written only by `registerDeviceToken` / `removeDeviceToken`, pruned when FCM reports `registration-token-not-registered` or `invalid-registration-token` |
| `digestSentAt` | Timestamp? | last successful weekly digest for this user; the unread window is `createdAt > digestSentAt` (§3.19) |
| `localModels` | array<map> | `{ modelKey, quantization, sizeBytes, checksum, state, installedAt? }` — client-reported; the server never asserts local readiness |
| `analyticsOptOut` | bool | honoured at write time by Analytics |
| `status` | string | `active` \| `suspended` \| `pendingDeletion` |
| `deletionRequestedAt` | Timestamp? | |

Array caps are enforced at write time; exceeding a cap returns `422` with the offending field, never
a silent truncation.

### 3.2 Organizations

`organizations/{orgId}`

| Field | Type | Notes |
|---|---|---|
| `name` | string | |
| `slug` | string | unique, URL-safe, immutable |
| `plan` | string | denormalized from the subscription for cheap reads; reconciled by trigger |
| `seatLimit` | int | |
| `defaultPolicyId` | string | ref → `policy` |
| `sso.enforced` | bool | legacy mirror; the authoritative SSO config is `sso_configs/{orgId}` (§3.24) |
| `sso.provider` | string? | `oidc` only — SAML is out of scope for v1 |
| `retentionDays` | int | 7–365 |
| `dataResidency` | string | `auto` \| region hint |
| `domainClaims` | map | **map keyed by domain**, server-written only (§3.2.2); value `{ verified, method: "dns_txt"\|"https_file", tokenHash, requestedAtMs?, requestedBy?, verifiedAtMs?, verifiedBy? }`. Cap 10. Rules exclude the field from client updates. `isVerifiedDomainClaim` requires `verified: true`, a 64-hex `tokenHash` and `verifiedAtMs > 0` |
| `status` | string | `active` \| `suspended` \| `pendingDeletion` |
| `ownerUid` | string | last-owner invariant enforced against `memberships` |
| `pendingDeletion` | map? | `{ requestedAtMs, deleteAfterMs, requestedBy, confirmedSlug }` — written by `requestOrgDeletion` (owner only, typed slug), cleared by `cancelOrgDeletion`; grace is 30 days |
| `invitationsSuspended` | bool | `true` while `status == "pendingDeletion"`; invitation writes refuse |
| `legalHold` | map? / null | `{ enabled: true, reason, setAt, setBy }` or `null` — a **mirror** for one-read decisions by the purge jobs and rules; the authoritative record is `legal_holds/org_<orgId>` |
| `deletionProgress` | map? | `{ startedAtMs, updatedAtMs, deleted: { <collection>: int }, complete: bool }` — written by `deleteOrgData` immediately **before** the org document is deleted, so it is readable only in the window between the last batch and the delete |
| `knowledgeStorageBytes` | int? | server-written accounting for `knowledge.storage` (MiB ceiling × 1 048 576); reserved by `reserveKnowledgeStorageBytes` in the indexing transaction and released when indexing fails. Never a client field; gating is `docs/COMMERCE.md` §2.3 |

`legal_holds/{scope}_{id}` — `{ scope: "user"\|"org", targetId, enabled, reason, setBy, setAt }`
(`legalHoldId()` = `${scope}_${id}`). The doc id is the hold identity: a second `setLegalHold` on the same
target rewrites the same document. `isLegalHoldActive()` returns true **only** when `enabled === true`;
an absent document, a malformed field or `enabled: false` all mean "no hold". Hold precedence: every
purge path and both hard-delete jobs skip a held target and count the skip in the run summary
(`deleteAccountData`, `deleteOrgData`, `purgeExpiredData`).

`users/{uid}.legalHold` — the same mirrored shape, `{ enabled, reason, setAt, setBy } | null`.

`deletion_tombstones/{sha256Hex(id).slice(0, 32)}` — two payload shapes, one per deletion path, both
with the doc id derived from the hash (never the raw id):

| Shape | Fields | Written by |
|---|---|---|
| account | `{ uidHash, deletedAtMs, counts }` | `hardDeleteUser` in `privacy/deletion.ts` |
| org | `{ orgIdHash, deletedAtMs, counts }` | `orgTombstone` in `privacy/org-deletion.ts` |

`counts` is a map of collection → deleted-document count. There is no name, slug, owner, or email in
either shape. It is the only evidence that a hard delete happened. Clients cannot read it; platform
admins can (rules).

`organizations/{orgId}/memberships/{uid}`

| Field | Type | Notes |
|---|---|---|
| `uid` | string | == doc id |
| `orgId` | string | redundant with path, required |
| `roleIds` | array<string> | refs → `roles`; system role keys are allowed values |
| `status` | string | `invited` \| `active` \| `suspended` \| `removed` |
| `projectIds` | array<string>? | optional restriction; absent = all projects |
| `invitedBy` / `invitedAt` | string / Timestamp | |
| `joinedAt` | Timestamp? | |
| `lastActiveAt` | Timestamp | throttled writes (max one per 5 min) |

### 3.2.1 Teams (D-2, ADR-007 note)

`organizations/{orgId}/teams/{teamId}` — a team is a **project-access grouping**, not a permission
role.

| Field | Type | Notes |
|---|---|---|
| `orgId` | string | required; equal to the path segment (tenancy is inherited from **both**) |
| `name` | string | 1–80 chars |
| `slug` | string | unique within the org, URL-safe |
| `memberUids` | array<string> | capped at 100; every uid must hold an active membership in the same org |
| `projectIds` | array<string>? | capped at 100; absent = the team grants nothing beyond membership |
| `createdBy` | string | |
| `createdAt` / `updatedAt` | Timestamp | |
| `schemaVersion` | int | |

Invariants:

1. **Teams never grant permissions.** Authorization is resolved from `memberships.roleIds` (ADR-008).
   A team only widens *which projects* a member can reach; a team member with `project.viewer` stays a
   viewer.
2. **`memberUids` cannot contain a non-member.** Adding a uid without an active membership in the same
   org is rejected by the callable and by rules.
3. **Team removal does not remove project access granted by role.** If a member's project access came
   from a role (no `memberships.projectIds` restriction), removing them from a team changes nothing.
   This is the most common misunderstanding of teams and is why they are documented here.
4. Deleting a team deletes only the grouping document; it never deletes projects or memberships.

`organizations/{orgId}/invitations/{inviteId}` — `{ orgId, email, roleIds, projectIds?, tokenHash,
expiresAt, acceptedAt?, invitedBy, status: "pending"|"accepted"|"revoked"|"expired", resendCount? }`.
The token is stored hashed only, plus a server-side signature bound to the hash.

- `projectIds` is optional, ≤ 50, and every id must belong to the same org (`assertProjectsInOrg`);
  acceptance re-validates the list and copies it onto the membership. A foreign project id is
  `DOCUMENT_INVALID` at invite time.
- `resendInvitation` issues a new token, **revokes the prior token**, keeps the same TTL, increments
  `resendCount`, and is rate-limited. `cancelInvitation` sets `status: "revoked"` (with a reason in the
  audit trail); acceptance refuses a revoked or superseded token with `AUTH_DENIED`.

### 3.2.2 Domain claims (`organizations.domainClaims`, no collection)

Domain ownership is proven out-of-band; the claim map is **server-written only** (the rules org-update
allowlist excludes `domainClaims`). Three callables exist, all org owner/admin, App Check-consuming and
rate-limited:

| Callable | Writes | Proof |
|---|---|---|
| `claimDomain` | `{ verified: false, method, tokenHash, requestedAtMs, requestedBy }` | returns the one-time token as `dnsRecordValue`; only `sha256("aurelith-verify=<token>")` is stored |
| `verifyDomainClaim` | `{ verified: true, method, verifiedAtMs, verifiedBy }` on success; nothing on failure | DNS TXT `_aurelith-verification.<domain>` = `aurelith-verify=<token>`, or `https://<domain>/.well-known/aurelith-verification.txt` (≤ 4 096 bytes) |
| `removeDomainClaim` | deletes the entry | refused while `sso_configs.allowedDomains` names the domain (`domain_in_use_by_sso`) |

Limits and refusals: `MAX_DOMAIN_CLAIMS = 10` (`domain_claim_limit`); invalid DNS name
`domain_invalid`; no pending claim `claim_not_found`; re-issue during verification `claim_changed`;
failed verification returns `dns_lookup_failed`, `dns_record_mismatch`, `https_fetch_failed` or
`https_content_mismatch` and records an audit `domain.claim.verification_failed` without touching state.
Re-claiming rotates the token and clears a prior verification. There is **no cross-org duplicate
refusal** yet (a routing ambiguity, not the takeover primitive). The takeover path — a client-written
`{verified:true}` authorising SSO — is closed: the field is server-written and SSO requires provenance
(rules `domain claims (server-written)`, 4 tests; `domain-claims.integration.test.ts`, 13). See
`docs/SSO.md` §9.1.

### 3.3 Authorization

`permissions/{permissionId}` (global, read-only to clients) — `{ key: "agents.run", resource: "agent",
action: "run", description, category }`.

`organizations/{orgId}/roles/{roleKey}` — **custom roles only**; the document id **is** the role key (`custom.<slug>`), which is why the placeholder is `{roleKey}`, not a membership role reference.

| Field | Type | Notes |
|---|---|---|
| `orgId` | string | |
| `key` | string | custom keys are namespaced `custom.<slug>`; cannot collide with a system key |
| `name` | string | |
| `permissionKeys` | array<string> | each must exist in `permissions/`; validated by `createCustomRole`/`updateCustomRole` |
| `system` | bool | always `false` here; `system: true` documents are immutable and not client- or callable-writable |
| `createdBy` | string | |

`deleteCustomRole` refuses while any membership references the key (`DOCUMENT_INVALID / role_in_use`),
and every create/update/delete is audited. Rules allow admin writes only for `custom.*`, non-system
documents.

**System roles are not documents.** `org.owner`, `org.admin`, `org.member`, `org.billing`,
`project.editor`, `project.viewer` are defined in code (`SYSTEM_ROLES`) and are immutable by
construction; a membership may reference them directly. This removes a global mutable-role collection
from the contract and makes privilege definitions reviewable in a diff.

### 3.4 Projects

`projects/{projectId}`

| Field | Type | Notes |
|---|---|---|
| `orgId` | string | |
| `name` / `description` | string | |
| `visibility` | string | `members` \| `org` |
| `status` | string | `active` \| `archived` |
| `archivedAt` | Timestamp? | |
| `memberUids` | array<string> | projection, capped at 200; larger projects are `planned` and require a contract addition |
| `defaultModelProfileId` | string? | |
| `createdBy` | string | |

### 3.5 Intelligence

`conversations/{conversationId}`

| Field | Type | Notes |
|---|---|---|
| `orgId` | string | |
| `projectId` | string | required — conversations belong to a project |
| `title` | string | |
| `titleGenerated` | bool | |
| `createdBy` | string | |
| `participants` | array<string> | uids, capped at 50 |
| `messageCount` | int | derived |
| `lastMessageAt` | Timestamp | |
| `pinned` / `archived` | bool | |
| `defaultDomain` | string | `auto` \| `local` \| `cloud` \| `hybrid` |
| `knowledgeCollectionIds` | array<string> | capped at 10 |

`conversations/{conversationId}/messages/{messageId}`

| Field | Type | Notes |
|---|---|---|
| `orgId` / `projectId` / `conversationId` | string | denormalized for collection-group queries |
| `role` | string | `user` \| `assistant` \| `system` \| `tool` |
| `content` | map | `{ text, parts: array<{type, ref?}> }` — media referenced by `documentId`, never inlined |
| `status` | string | `complete` \| `streaming` \| `cancelled` \| `failed` \| `truncated` |
| `executionId` | string? | ref → `inference_executions` |
| `citations` | array<map> | `{ chunkId, documentId, page?, spanStart?, spanEnd?, score }`, capped at 50 |
| `groundingState` | string | `grounded` \| `ungrounded` \| `not-applicable` |
| `parentMessageId` | string? | regenerate/sibling chain |
| `tokenCount` | int? | from the provider when reported, else an estimate flagged `estimated: true` |
| `clientMessageId` | string? | idempotency key for offline flush |

Messages are append-only except `status`/`citations` transitions while streaming.

### 3.6 Knowledge

`collections/{collectionId}`

| Field | Type | Notes |
|---|---|---|
| `orgId` | string | |
| `scope` | string | `org` \| `project` |
| `projectId` | string? | required when `scope = project` |
| `name` / `description` | string | |
| `egressPolicy` | string | `local-only` \| `allow-cloud` — gates whether chunks may be sent to a cloud model |
| `embedder` | map | `{ provider, model, dims, version }` |
| `activeIndexId` | string | ref → `knowledge_indexes` |
| `chunkCount` | int | derived, reconciled by trigger |
| `status` | string | `indexing` \| `queryable` \| `stale` \| `failed` |
| `shares` | map | one key **per grant target**: `user_<uid>` or `team_<teamId>` → `{ kind: "user"\|"team", access: "view"\|"edit", grantedBy, grantedAt }`. There is **no cap** on the number of keys; the practical bound is the org's team count plus the members an admin shares with |
| `teamShares` | — | **removed in Rev 1.4.** Team grants live in `shares["team_<teamId>"]`; nothing writes a separate map |

**`shares` is a map, not an array** (Rev 1.3). The v1 contract said "array of `{ targetType, targetId,
access }`"; **DIFFERS**, because security rules cannot iterate an array of maps — a map key can be addressed
as `resource.data.shares.get("user_" + uid)`, which is what makes read/edit enforcement possible at all.
`shareKey(uid)` and `teamShareKey(teamId)` in `functions/src/collaboration/shares.ts` are the only writers of
the key format.

**One key per grant, expanded at read time (X2).** `shareCollection` writes exactly one entry — no fan-out
to members — and `revokeShare` deletes exactly one key. The consequences are now the *good* ones:

- adding a member to a team **does** grant access to that team's collections immediately, because the grant
  is evaluated against current `memberUids` at read time;
- removing a member from a team **does** revoke it, for the same reason;
- revoking a team cannot disturb a direct `user_<uid>` grant for the same person, and vice versa;
- nothing can drift, because there is no second copy of the expansion to keep in sync.

**Who can enforce what** — this asymmetry is the cost of the design:

| Grant key | Enforced by | Why |
|---|---|---|
| `user_<uid>` | `firestore.rules` **and** callables | `shareAccess()` does a single map-key lookup, which rules can evaluate |
| `team_<teamId>` | **callables only** (`searchOrg`, any future team-aware reader) | rules cannot enumerate the caller's teams; a direct client read of a team-shared collection is denied |

Direct writes to `shares` are admin-only in rules:
`(!diff.affectedKeys().hasAny(['shares']) || isOrgAdmin(orgId))`, and a `view`/`edit` sharee may otherwise
update the document. Reads are allowed when the caller is a platform admin, an org member, **or** holds a
`user_<uid>` share.

`revokeShare` also deletes a legacy `shares["__teams"]` key when present, so a collection shared before the
X2 reshape loses its frozen expansion on revoke. Nothing writes that key any more.

`knowledge_indexes/{indexId}`

| Field | Type | Notes |
|---|---|---|
| `orgId` / `collectionId` | string | |
| `kind` | string | `vector` \| `keyword` \| `hybrid` |
| `embedder` | map | frozen at build time; changing it requires a new index |
| `dims` | int | |
| `status` | string | `building` \| `ready` \| `retired` |
| `chunkCount` | int | |
| `builtAt` | Timestamp? | |
| `documentIds` | array<string> | capped at 500; beyond that, filter by `knowledge_chunks.indexId` |

`knowledge_chunks/{chunkId}`

| Field | Type | Notes |
|---|---|---|
| `orgId` / `collectionId` / `projectId` | string | denormalized |
| `documentId` | string | source document |
| `indexId` | string | immutability is per-index |
| `text` | string | ≤ 2 KB enforced |
| `sourceSpan` | map | `{ page?, start, end, bbox? }` |
| `checksum` | string | sha256 of normalized text |
| `tokens` | int | |
| `embedding` | vector | `FieldValue.vector(...)` where a Firestore vector field is used; otherwise `embeddingRef` |
| `metadata` | map | `{ headingPath: array<string>, labels: array<string>, language }` |
| `ordinal` | int | position within the document |

`knowledge_chunks` is the largest collection in the system. It is **write-once per `indexId`** and
must never be updated in place: a re-index creates new chunks with a new `indexId`, and the old ones
are retired and then deleted. Chunks are never rendered directly; they are always joined to their
document for display.

### 3.7 Documents

`documents/{documentId}`

| Field | Type | Notes |
|---|---|---|
| `orgId` / `projectId` | string | |
| `kind` | string | `upload` \| `generated` \| `export` \| **`image`** \| **`video`** (`image`/`video` are written by multimodal ingestion) |
| `fileName` / `mimeType` | string | mime from sniffing, not the client claim |
| `title` | string? | multimodal only: filename stem, separators normalized, ≤ 200 chars |
| `contentType` | string? | multimodal only: the object content type after checks |
| `sizeBytes` | int | |
| `storagePath` | string | object path in the org bucket; never a public URL |
| `checksum` | string | sha256 |
| `status` | string | `quarantined` \| `processing` \| `ready` \| **`indexed`** \| `metadata_only` \| `entitlement_limited` \| `failed` \| `rejected`. **`indexed` means chunks were written**, even if embeddings are absent (`knowledge_indexes.status` then holds `pending_embeddings`); `metadata_only` is a multimodal document with no text/chunks; `entitlement_limited` is an advanced-extraction skip (`documents.advanced` absent, `entitlementDenied` set); `failed` carries `failureCode` + `failureReason` |
| `processedBy` | string? | multimodal only: `"multimodal-ingest"` |
| `failureCode` / `failureReason` | string? | written on failure (e.g. `DOCUMENT_INVALID` / `unsupported_image_type`, `image_probe_corrupt_header`) |
| `chunkCount` / `indexedAt` | int? / Timestamp? | written when chunks land (`indexed`); the index document also carries `chunkCount` + `embeddedCount` |
| `width` / `height` | int? | image only: header-probed dimensions |
| `ocr` | map? | image only, one of `{status:"extracted", chars, languageCodes}` \| `{status:"empty", languageCodes}` \| `{status:"unavailable", reason:"MODEL_UNAVAILABLE", variable}` \| `{status:"entitlement_denied", key:"documents.advanced"}` \| `{status:"failed", reason:"MODEL_UNAVAILABLE"}` |
| `durationMs` | int? / null | video only: probed from `mvhd`/EBML Duration in the first or last 1 MiB; `null` when unparseable — never guessed |
| `stage` | string? | last pipeline stage on failure |
| `pageCount` | int? | |
| `extraction` | map? | `{ textPath, language, ocr: bool }` for upload pipelines; multimodal OCR uses `ocr` instead |
| `analysis` | map? | kind-dependent: `upload` → `{ schemaId, fields: array<{ key, value, page?, confidence? }> }` capped at 500 fields; `video` → `{ status: "unsupported", reason: "frame_extraction_not_implemented" }` |
| `provenance` | map? | for `generated`: `{ executionId, promptHash, model, seed? }` |
| `collectionId` | string? / null | the collection this document belongs to — **a single field, not the v1 `collectionIds` array**. `knowledge/ingest` reads it to choose the target collection and `searchOrg` filters documents by it; nothing in the repo writes `collectionIds`, so the array shape is retired. A document in several collections is not represented |

### 3.8 Tasks

`tasks/{taskId}`

| Field | Type | Notes |
|---|---|---|
| `orgId` / `projectId` | string | |
| `title` / `description` | string | |
| `status` | string | `todo` \| `doing` \| `blocked` \| `done` |
| `assigneeUid` | string? | |
| `dueAt` | Timestamp? | |
| `labels` | array<string> | capped at 12 |
| `links` | array<map> | `{ type: "conversation"\|"document"\|"agentRun"\|"workflowRun", id }`, capped at 20 |
| `closedBy` | map? | `{ type, id }` — set when an agent closes the task |
| `closedAt` | Timestamp? | |
| `orderKey` | string | lexicographic rank for board ordering |
| `createdBy` | string | |

### 3.9 Agents

`agents/{agentId}` — `{ orgId, projectId?, name, description, status: "draft"|"published"|
"deprecated", currentVersionId, publishedVersionId?, createdBy, tags: array<string> }`.

`agent_versions/{versionId}`

| Field | Type | Notes |
|---|---|---|
| `orgId` / `agentId` | string | |
| `version` | int | monotonic per agent; `(agentId, version)` unique |
| `systemPolicy` | string | prompt/policy text |
| `modelProfileId` | string | |
| `allowedTools` | array<string> | tool keys |
| `deniedTools` | array<string> | wins over allow |
| `domainPolicy` | string | `local-only` \| `cloud-only` \| `auto` |
| `memoryScope` | string | `none` \| `run` \| `conversation` \| `project` |
| `limits` | map | `{ maxSteps, maxWallClockMs, maxCostMinor }` |
| `approvalRequired` | array<string> | tool keys or step kinds |
| `onDenied` | string | `halt` \| `continue` |
| `inputSchema` / `outputSchema` | map | JSON Schema subset |
| `immutable` | bool | always `true` after create |

Versions are immutable: an "edit" writes a new document with `version + 1`. There is no update path.

### 3.10 Orchestration

`agent_runs/{runId}` — **normative fields below are required by the runtime**
(`functions/src/orchestration/runtime.ts`, `state-machine.ts`, `modules/agent-runs.ts`). A run without
`phase`, `plan`, `input` and `limits` cannot be resumed, and a run without `steps`/`approvals` cannot be
audited.

| Field | Type | Notes |
|---|---|---|
| `orgId` / `projectId` | string / string? | `projectId` nullable |
| `agentId` / `agentVersionId` | string / string? | version pin; nullable until a published version exists |
| `triggeredBy` | map | `{ type: "user"\|"workflow"\|"schedule", id }` |
| `status` | string | **persisted, dashboard-facing**: `queued` \| `running` \| `paused` \| `completed` \| `failed` \| `cancelled` |
| `phase` | string | **internal state machine value**, 15 states — authoritative (§3.10.1) |
| `domain` | string | `"server"` for every tool-only run: the plan executes no model, so there is no local/cloud/hybrid routing to report |
| `plan` | array<map> | `{ toolId: string, input: unknown }`, ordered, **cap 200**; persisted so a run is resumable without the client re-sending it |
| `input` | map | `{ objective: string (≤ 2 000), params?: map }` — the human intent the plan serves |
| `limits` | map | `{ maxSteps: int ≤ 200, maxWallClockMs: int ≤ 600 000, maxToolCalls: int ≤ 200 }`; defaults 20 / 60 000 / 20 |
| `stepCount` / `toolCallCount` | int | running totals, incremented per pass |
| `costMinor` / `tokenTotal` | int | |
| `startedAt` / `endedAt` | Timestamp / Timestamp? | `endedAt` is `null` until terminal |
| `errorCode` | string? | taxonomy code, `null` while healthy |
| `verifierVerdict` | map? | `{ passed: bool, reasons: array<string> }` |
| `steps` | array<map> | append-only step log, **cap 200** (§3.10.2) |
| `approvals` | array<map> | **cap 20** (§3.10.2) |
| `cancelledBy` / `cancelReason` | string? / string? | set by `cancelAgentRun` |
| `createdBy` / `correlationId` | string | |

#### 3.10.1 `phase` is authoritative; `status` is a projection

`status` exists so existing dashboards and rules keep working with a six-value enum. **`phase` is the
state machine**: every transition is validated against `TRANSITIONS` in
`functions/src/orchestration/state-machine.ts`, guards fail closed, and a terminal phase has no outgoing
edge at all. Both fields are written in the same update.

The 15 phases: `CREATED`, `VALIDATING`, `CLASSIFYING`, `POLICY_CHECK`, `PLANNING`,
`AWAITING_APPROVAL`, `EXECUTING`, `VERIFYING`, `COMPLETED`, `FAILED`, `CANCELLED`, `REJECTED`,
`TIMED_OUT`, `PAUSED`, `REQUIRES_REAUTH`.

Normative mapping (`persistedStatusFor`), lossless because `phase` is retained:

| `phase` | `status` |
|---|---|
| `CREATED`, `VALIDATING`, `CLASSIFYING`, `POLICY_CHECK`, `PLANNING` | `queued` |
| `EXECUTING`, `VERIFYING` | `running` |
| `AWAITING_APPROVAL`, `PAUSED`, `REQUIRES_REAUTH` | `paused` |
| `COMPLETED` | `completed` |
| `FAILED`, `REJECTED`, `TIMED_OUT` | `failed` |
| `CANCELLED` | `cancelled` |

Consequences that are part of the contract:

1. **`REJECTED → failed`, `TIMED_OUT → failed`, `REQUIRES_REAUTH → paused`** are the three mappings that
   lose information if `phase` is dropped. They are acceptable **only** because `phase` is written on the
   same document. A writer that sets `status` without `phase` is a defect.
2. **A terminal `status` is final.** `isPersistedTerminal()` treats `completed`/`failed`/`cancelled` as
   final; no code path reopens a run. `REJECTED`/`TIMED_OUT` are terminal *phases* whose persisted status
   is `failed`.
3. **Clients must not infer progress from `status` alone.** `paused` covers three distinct situations
   (awaiting approval, paused, re-auth required) that need different UI. Read `phase`.
4. **Guards are part of the contract**: `COMPLETED` requires `verifierPassed`, `EXECUTING` from
   `REQUIRES_REAUTH` requires `reauthCompleted`, and resuming from `AWAITING_APPROVAL` requires
   `approvalGranted`. An absent signal is a "no".

#### 3.10.2 `steps[]` and `approvals[]`

A step entry is:

| Key | Type | Notes |
|---|---|---|
| `index` | int | ordering key, unique within a run |
| `kind` | string | `plan` \| `tool` \| `observe` \| `verify` |
| `toolKey` | string? | the tool id for `kind == "tool"` |
| `inputHash` | string? | hash of the step input; the raw input is not stored on the step |
| `outputSummary` | string? | bounded summary, never the full output |
| `status` | string | `ok` \| `denied` \| `retried` \| `skipped` \| `error` |
| `startedAt` | Timestamp | |
| `durationMs` | int | |
| `errorCode` | string? | taxonomy code on `error`/`denied` |
| `approvalId` | string? | links the step to its approval request |

An approval entry is:

| Key | Type | Notes |
|---|---|---|
| `approvalId` | string | |
| `stepIndex` | int | the step it gates |
| `toolId` | string | the tool the step would call |
| `requestedAt` / `expiresAt` | Timestamp | TTL is **15 minutes** (`APPROVAL_TTL_MS`) |
| `status` | string | `pending` \| `approved` \| `denied` \| `expired` |
| `decidedBy` / `decidedAt` | string? / Timestamp? | set on approve/deny; expiry sets `decidedAt` only |
| `note` | string? | ≤ 500 chars, from the approver |

Rules:

1. **`steps` and `approvals` are array fields, not subcollections.** They are updated under a per-run
   transaction; `index` orders steps and `stepIndex` links approvals.
2. **The plan is persisted, not replayed from the client.** `plan` is what makes a pause-and-resume run
   deterministic: the resumed pass reads `plan` from the document.
3. **`input` is the objective, not the payload.** Per-step inputs live only as `inputHash` on the step;
   anything that must be re-executed comes from `plan[i].input`, which is server-read.
4. **Approval gates are per step, single-use, and admin-only.** A `pending` approval that is past
   `expiresAt` is `expired`, transitioned by `phase: TIMED_OUT` / `status: failed` with
   `errorCode: AGENT_TIMEOUT`.
5. **A denied approval is `phase: REJECTED`, `errorCode: AGENT_PERMISSION_DENIED`, `status: failed`.**

**Where reservation fields live (correction to the earlier draft of this section):**
`reservedTokens` and `overReserved` are **not** `agent_runs` fields. They belong to
`inference_executions` (§3.14), because the token meter is an inference meter. An agent run reports
`tokenTotal`, not a reservation.

### 3.11 Workflows

`workflows/{workflowId}` — the editable shell. Client-writable by **org owner/admin** only; runs and
versions are server-only.

| Field | Type | Notes |
|---|---|---|
| `orgId` | string | tenant |
| `name` | string | 2–120 chars |
| `description` | string? | ≤ 500 |
| `status` | string | `draft` \| `published` \| `disabled` |
| `draft` | unknown | the editable `WorkflowDefinition`; validated on publish |
| `publishedVersion` | int | last published number |
| `currentVersionId` / `publishedVersionId` | string? | pointers |
| `publishedAt` | Timestamp? | |
| `createdBy` / `createdAt` / `updatedAt` | string / Timestamp / Timestamp | |
| `schedule` | map? | scheduled workflows only: `{ intervalMinutes, nextRunAt, nextRunAtMs, lockedUntil, lockedUntilMs, lastRunAt }` |

`workflow_versions/{versionId}` — **immutable** after create, written by `publishWorkflow`.

| Field | Type | Notes |
|---|---|---|
| `versionId` / `orgId` / `workflowId` | string | |
| `version` | int | monotonic per workflow |
| `graph` | object | `{ name, description, trigger, nodes, edges, variables?, inputs?, outputs?, limits }` |
| `validation` | map | `{ valid, errors }` from the validator |
| `immutable` | bool | always `true` |
| `createdBy` / `createdAt` | string / Timestamp | |

`workflow_runs/{runId}` — the run. **A run pins `workflowVersionId`**, so editing a draft cannot change an
in-flight run. Webhook runs use the deterministic id
**`wh_<sha256(workflowId + "\n" + idempotencyKey) first 30 hex>`**.

| Field | Type | Notes |
|---|---|---|
| `orgId` / `workflowId` / `workflowVersionId` | string | |
| `projectId` | string? / null | |
| `status` | string | `queued` \| `running` \| `paused` \| `completed` \| `failed` \| `timed_out` \| `rejected` \| `cancelled` (`WORKFLOW_RUN_STATUS`, 8 values in `functions/src/workflows/types.ts`) |
| `phase` | string / null | `COMPLETED`, `FAILED`, `AWAITING_APPROVAL`, `TIMED_OUT`, `CANCELLED`, `REJECTED` — `RuntimePhase`, complete; `null` while `queued`/`running` before the first result. Written with `status` in the same update through `PHASE_STATUS` (`functions/src/workflows/status.ts`) |
| `trigger` | map | `{ type: "manual"\|"schedule"\|"webhook", id }` |
| `inputs` | map | |
| `nodeStates` | map | `<nodeId, { status, startedAtMs?, endedAtMs?, attempts, outputSummary?, output?, errorCode?, approvalId? }>` — max 40 keys |
| `stepCount` | int | |
| `outputs` | map | terminal `output.return` values |
| `errorCode` | string? / null | |
| `approvals` | array<map> | `{ approvalId, nodeId, requestedAt, expiresAtMs, status: "pending"\|"approved"\|"denied"\|"expired", decidedBy?, decidedAt?, note? }` — a repeat decision returns `duplicate: true` and never rewrites a decided entry |
| `pendingApproval` | map? | `{ nodeId, approvalId }` when parked |
| `startedAt` / `endedAt` | Timestamp / Timestamp? | |
| `createdBy` / `correlationId` | string | scheduler uses `system:scheduler` |
| `createdAt` / `updatedAt` | Timestamp | |

**Budget fields.** There is **no `budgets` field on the run**. Limits live on the pinned version as
`graph.limits = { maxNodes ≤ 40, maxSteps ≤ 200, maxWallClockMs ≤ 600000, maxParallel ≤ 16 }` and the
runtime reads them from that version. `maxParallel` is validated to **16** but executed as
`min(maxParallel ?? 4, 8)`; the persisted 16 is a ceiling, not a promise of 16 concurrent regions.
`startedAtMs` is a runtime mirror of `startedAt` used for the wall-clock check; persisting a separate
`budgets` snapshot is **not implemented** and would be a denormalisation, not an existing field.

There is no `nodes` subcollection and no `lockedUntil` on the run: the 40-node cap keeps the state map
atomic, and the lease belongs to `workflows.schedule` (§3.11.1).

### 3.11.1 Schedule lease on `workflows.schedule`

`workflows.schedule` is `{ intervalMinutes, nextRunAt, nextRunAtMs, lockedUntil, lockedUntilMs, lastRunAt }`.
`lockedUntilMs` is a **lease**, not a fixed window: the scheduler claims it as `now + RUN_LEASE_MS`
(4 min) inside a transaction, and the running instance extends it after every node completion with
`computeLeaseTarget` = `min(now + 4 min, startedAt + maxWallClockMs)`, writing only when the target is
greater than the stored value. A tick starts a run only when `nextRunAtMs <= now` **and**
`lockedUntilMs <= now`; a live lease is skipped, never queued. A failed renewal ends the run
`FAILED / SYNC_FAILED`.

### 3.12 Integrations

`integrations/{integrationId}` — id `int_<orgId first 10>_<provider>_<identityRef stripped, first 40>`.
Written only by `functions/src/integrations/callables.ts`; clients may create a `disconnected` document
with no `secretRef`, and may never introduce or change `secretRef`.

| Field | Type | Notes |
|---|---|---|
| `integrationId` | string | == doc id |
| `orgId` | string | tenant |
| `provider` | string | `slack` \| `github` \| `http` \| `webhook_out` (`PROVIDERS`) |
| `kind` | string | duplicate of `provider`, kept for the workflow executor's `ResolvedIntegration.kind` |
| `status` | string | `connected` \| `disconnected` \| `degraded` \| `error` (`INTEGRATION_STATUSES`) |
| `capabilities` | array<string> | copied from the adapter: `chat.postMessage`, `repo.read`, `request`, `post` |
| `config` | map | provider config that passed `CONFIG_SCHEMAS[provider]` (strict) |
| `allowedHosts` | array<string> | **written at connect** (X1): adapter defaults merged with the admin list, validated (≤20, hostname-only, lowercase, one leading `*.`), deduped |
| `events` | array<string> | `webhook_out` only: the subscribed events from `WEBHOOK_EVENTS`; defaults to all six when the connect config omits them; `[]` for every other provider |
| `secretRef` | string? / null | Secret Manager **version** name, never a token. Replaced by `hasSecret: boolean` in every callable response |
| `providerRef` | string? / null | provider-side id (Slack `team.id`, GitHub `login`) |
| `identityRef` | string? / null | `slack:<teamId>`, `github:<login>`, `<provider>:<orgId>` for secret-mode providers |
| `connectedBy` / `connectedAt` | string / Timestamp | |
| `disconnectedBy` / `disconnectedAt` / `disconnectReason` | string? / Timestamp? / string? | written by `disconnectIntegration` |
| `lastCheckAt` | Timestamp? | last health check |
| `lastStatus` | string? | `connected` \| `degraded` |
| `lastErrorCode` | string? / null | last health failure code |
| `consecutiveFailures` | int | breaker counter |
| `circuitOpenUntilMs` | int? / null | breaker window end |

**`lastCheckAtMs` does not exist on the document.** `IntegrationRecord.lastCheckAtMs` is a *read-side*
projection: `readIntegration` converts the `lastCheckAt` Timestamp with `readMillis`. Callable responses
and `listIntegrationHealth` expose `lastCheckAtMs`; a Firestore query must use `lastCheckAt`.

**`allowedHosts: string[]`** is written by `completeIntegrationCallback` through
`resolveAllowedHosts(provider, requested)` — adapter defaults (`slack.com`, `*.slack.com`;
`api.github.com`) merged with `config.allowedHosts`, validated and deduped. It is the field the
`integration.http` workflow executor reads.

- `http` requires at least one host: an empty merged list refuses at connect with
  `DOCUMENT_INVALID / allowlist_required`, and the schema's `min(1)` rejects a missing list earlier.
- Every host outside the persisted list is refused at execution by `assertSafeHttpUrl` (public-address
  rules, no loopback/private/link-local/metadata, redirects re-validated). A document with an empty list —
  only possible if hand-edited — fails `INTEGRATION_UNAVAILABLE / integration_allowlist_empty`.
- Executor limits: **15 s** (`HTTP_TIMEOUT_MS`), at most **2** redirects (`HTTP_MAX_REDIRECTS`), body
  capped at **2 MiB** (`HTTP_MAX_BYTES`). Provider adapters use `PROVIDER_TIMEOUT_MS = 10 s`.

`secretRef` is a **reference**, never a secret. A document containing a token is a P1 defect, and
`assertNoTokenMaterial` refuses the write rather than trusting review.

### 3.12.1 `integration_states/{stateId}` — OAuth state

Server-only (`allow read, write: if false`). Id is `st_` + first 32 hex of `sha256(state)`; the raw state
is never stored on its own, only as `stateHash`.

| Field | Type | Notes |
|---|---|---|
| `stateId` | string | == doc id |
| `uid` | string | initiator; the callback must match |
| `orgId` | string | tenant; must match |
| `providerId` | string | must match |
| `redirectUri` | string | the URI used for the code exchange, taken from this record |
| `stateHash` | string | `sha256(state)` |
| `expiresAtMs` | int | `createdAtMs + 10 min` (`STATE_TTL_MS`) |
| `usedAtMs` | int? / null | set once, inside the consume transaction |
| `createdAtMs` | int | |

Created with `.create()` — a colliding id fails instead of overwriting. Consumed in a transaction that
rejects `state_unknown`, `state_replayed`, `state_expired` and `state_mismatch` with `AUTH_DENIED`.

#### `integration_states/health_cursor` (X5)

One fixed-id document, not an OAuth state. Written by `checkIntegrationHealth` at the end of every tick.

| Field | Type | Meaning |
|---|---|---|
| `lastIntegrationId` | string? / null | the last integration read in the page; `null` means "next tick starts from the beginning" |
| `updatedAt` | Timestamp | when the cursor moved |

The job reads this, `startAfter`s it (ordered by `__name__`), caps at 200 integrations per tick and runs
checks in chunks of 20. When a page is short the cursor is reset to `null`; when `startAfter` returns empty
with a cursor set, the job wraps to the start in the same tick.

### 3.12.2 `integration_deliveries/{deliveryId}` — the outbound webhook queue

Written by `enqueueWebhookEvent` (one document per event × subscribed integration) and advanced by the
every-minute `processWebhookDeliveries` worker. Server-only: platform admins may read, nobody may write
from a client.

| Field | Type | Notes |
|---|---|---|
| `deliveryId` | string | `dlv_` + first 28 hex of `sha256("<envelopeId>\n<integrationId>")`; == doc id |
| `integrationId` / `orgId` / `event` | string | target connector, tenant, catalog event |
| `envelope` | map | the full `{event, version:"1", id, occurredAt, orgId, data}` sent on the wire |
| `status` | string | `pending` → `retrying` → `sent` \| `dropped` |
| `attempt` | int | incremented by the **claim**, before the HTTP call |
| `dueAtMs` | int | earliest time the next attempt may run |
| `leaseUntilMs` | int? / null | claim lease (`now + 60 s`); a live lease blocks a second claim |
| `lastAttemptAtMs` | int? | last claim time |
| `lastStatusCode` | int? / null | HTTP status of the last attempt |
| `lastErrorCode` | string? / null | `integration_not_connected`, `integration_url_missing`, `secret_store_unavailable`, or the provider code |
| `sentAt` | Timestamp? | success marker |
| `createdAt` / `updatedAt` | Timestamp | |

Retry ladder `[0, 1, 5, 25]` minutes, give up after 4 attempts (audit `integration.delivery.dropped` +
`integration_webhook_dropped` notification). Full semantics: `docs/EVENTS.md` §5–§6.

**DIFFERS from Rev 1.3, which said this collection had no writer.** It does now. The earlier note is
replaced, not kept.

### 3.13 Models

`model_profiles/{modelId}` — `{ orgId, name, taskClass: "chat"|"reasoning"|"extraction"|
"embedding"|"vision"|"asr", primaryModelId, fallbackModelId?, domainPolicy, temperature?,
maxOutputTokens?, params: map, createdBy }`. The doc id is `modelId` in the contract; it is a profile
id, not a catalog model id — `primaryModelId` points at the catalog entry.

**The availability catalogue is code, not this collection.** `functions/src/models/registry.ts` is
authoritative: routing (`functions/src/workflows/ai.ts`) can construct exactly one provider (`vertex`)
with `AURELITH_MODEL_ID` (default `gemini-3.8-flash`), and `listModelProfiles` returns that static
snapshot — it never reads `model_profiles` and never probes a provider live. `model_profiles` documents
are per-org provider configuration (written by `configureModelProviders` as
`provider_<orgId>_<provider>`); a document there is not evidence that a model is routable.

| Registry id | Provider | Available | Reason when unavailable |
|---|---|---|---|
| `gemini-3.8-flash` | `vertex` | true | — |
| `gemini-1.5-flash` | `vertex` | false | `model_retired` |
| `gemini-3.5-flash-lite` | `firebase-ai-logic` | false | `provider_not_wired` |
| `gemini-nano` | `on-device` | false | `on_device_runtime_not_shipped` |

### 3.14 Inference

`inference_executions/{executionId}` — owned by Inference. Written by
`beginInferenceExecution` (create + reserve) and `completeInferenceExecution` (commit + release), never
by a client.

| Field | Type | Notes |
|---|---|---|
| `uid` | string | the actor; part of the access predicate |
| `orgId` / `projectId` | string? | `orgId` is `null` for personal (user-scoped) executions |
| `mode` | string | `local` \| `cloud` \| `hybrid` (the requested routing mode) |
| `provider` | string | `local` \| `firebase-ai-logic` |
| `modelId` | string | |
| `conversationId` / `messageId` | string? | |
| `status` | string | `RUNNING` → `succeeded` \| `failed` \| `cancelled` \| `TIMED_OUT` |
| `estimatedTokens` | int? | pre-run estimate, used **only** for the reservation, never billed |
| `reservedTokens` | int | currently held in `reserved.<metric>`; **0 once settled** |
| `reservationPeriod` / `period` | string | `YYYY-MM` (UTC) |
| `reservationMetric` / `usageMetric` | string | metric key the reservation was taken against |
| `entitlementKey` | string | the capability key that gated the run (`intelligence.local` / `intelligence.cloud`) |
| `tokenUsage` | map? | `{ input, output }` as reported by the provider or client |
| `totalTokens` / `billedTokens` | int? | total observed vs. committed to the meter |
| `releasedReservedTokens` | int? | units returned to the period on settle |
| `overReserved` | int (0/1) | **1 when actual usage exceeded the hold** — an alerting signal, not an error |
| `latencyMs` | int? | |
| `errorCode` | string? | taxonomy code |
| `usageEventId` | string? | the `usage_events` row committed for this execution |
| `startedAt` / `startedAtMs` | Timestamp / int | both are written; range queries use `startedAtMs` |
| `completedAt` | Timestamp? | |
| `correlationId` | string | |

Rules:

1. **One-shot.** `RUNNING` → terminal only. A repeat of the same terminal status is **idempotent** (no
   state change, no second usage event); a *different* terminal status is a conflict
   (`SYNC_CONFLICT`). Implemented as `classifyCompletion()`.
2. **Only `succeeded` with `actualTokens > 0` commits usage.** `failed`, `cancelled` and `TIMED_OUT`
   release the hold and bill **nothing** (`reservationOutcome()`).
3. **A release can never exceed the hold** — `min(reservedTokens, heldInPeriod)` — which is what makes a
   double-release harmless.
4. **`overReserved = 1` when actual > released**; the difference is still committed, so the meter never
   loses usage. It is a signal that the estimate was too low, not a failure.
5. **This is the only collection where a cost/token figure may be trusted.** Reports aggregate it; they
   never recompute from a mutable price table.

### 3.15 Usage

Two documents and one map. There is **no usage subcollection** (ADR-011).

#### 3.15.1 `usage_events/{eventId}` — the append-only ledger

`{ orgId?, uid, projectId?, metric, quantity: int, unit, sourceRef: {type, id}, occurredAt,
billingPeriod: "YYYY-MM", dedupeKey, idempotencyKeyHash }`.

`dedupeKey` is unique per `(scope, metric, period, dedupeKey)`: at-least-once delivery becomes
exactly-once accounting. `uid` is required for user-scoped meters. Metric keys contain dots
(`inference.tokens`, `local.inference.tokens`) and are **metric names, not entitlement keys**.

#### 3.15.2 `usageCounters` — a map field on the tenant document

`usageCounters` is a **field**, not a collection:

```
organizations/{orgId}.usageCounters["2026-11"]["inference.tokens"]          = 1430221   // committed
organizations/{orgId}.usageCounters["2026-11"]["reserved.inference.tokens"] = 12000     // held
organizations/{orgId}.usageCounters["2026-11"]["__total"]                   = 1442221   // all metrics
users/{uid}.usageCounters[…]                                                // user-scoped meters
```

| Key | Meaning |
|---|---|
| `<metric>` | **committed** usage for the period |
| `reserved.<metric>` | **held** units, reserved by a RUNNING execution and not yet committed or released |
| `__total` | sum across metrics for the period (convenience, never used for quota) |

**Flat keys, written with explicit `FieldPath` segments.** The write is
`tx.update(ref, new FieldPath("usageCounters", period, metric), FieldValue.increment(n))` — **not**
`tx.update(ref, "usageCounters." + period + "." + metric, ...)` (string path — wrong).

Why this is normative: a dot in a *string* field path is a **path separator**, so
`usageCounters.2026-11.inference.tokens` would create
`{ usageCounters: { "2026-11": { inference: { tokens: N } } } }` — a nested map three levels deep with a
metric name split in half. The failure mode is silent: `readPeriodTotal("inference.tokens")` then
returns **0**, the quota gate believes nothing has been used, and the meter stops enforcing. Every
read/write/reservation in `functions/src/lib/usage-ledger.ts` therefore goes through `FieldPath`
segments, which are taken literally.

#### 3.15.3 The quota invariant

```
available = limit − committed − reserved        (computed inside the same transaction)
```

- **Same transaction** as the reservation: the counter document is read, `available` is computed, the
  reservation is incremented, and the execution document is created — all-or-nothing. There is no window
  in which two concurrent begins both see the same free budget.
- **No partial grants and no rounding down.** A request larger than `available` is refused with
  `INFERENCE_QUOTA_EXCEEDED` (`reason: "insufficient_token_budget"`), not clamped to what fits.
- **`limit === undefined` means unmetered** (entitlement-only plans): the gate returns
  `remaining: null` and `reservedTokens` is 0.
- **`remaining` in a response is informational and post-reservation.** It is a snapshot after the hold
  was taken. A client must not treat it as a budget it can spend: the next begin re-reads the counter.
- Reservations are released by settlement or by `reconcileStaleReservations` (5 / 10 / 15-minute
  timeouts by mode). A stale hold is a real outage of budget, which is why the sweep exists.

#### 3.15.4 Derived views

`getUsageSummary` and the `usage.summary` tool read the **committed** map only and explicitly exclude
outstanding reservations. `__total` is a convenience for dashboards; quota math never uses it.

### 3.16 Billing

Three collections, three owners, **one home each** (D-1, ADR-009). There is no org-scoped copy of any
of them; every one carries `orgId` and is written only by its owning context.

`subscriptions/{subscriptionId}` — owned by Billing. **Document id is the `orgId`**, so one tenant
cannot accumulate two subscriptions.

| Field | Type | Notes |
|---|---|---|
| `orgId` / `subscriptionId` | string | both equal the document id |
| `planKey` | string | |
| `status` | string | `trialing` \| `active` \| `past_due` \| `suspended` \| `canceled` \| `expired` — the state machine is `functions/src/billing/subscription-state.ts` and `docs/COMMERCE.md` §5 |
| `quantity` | int | seats |
| `currentPeriodStart` / `currentPeriodEnd` | Timestamp | |
| `currentPeriodStartMs` / `currentPeriodEndMs` | int | **millisecond mirrors** — the daily scheduler reads these to avoid re-parsing Timestamps |
| `cancelAtPeriodEnd` | bool | |
| `provider` | string | `stripe` \| `manual` |
| `providerRef` | string? | external id |
| `pendingChange` | map? | `{ planKey, effectiveAt, effectiveAtMs, requestedAt, requestedBy }` — a scheduled downgrade |
| `dunning` | map? | `{ failureCount, step, offsetDays, startedAt, nextAttemptAtMs }` — written on the first failed payment |
| `proration` | map? | `{ fromPlanKey, toPlanKey, fromPriceMinor, toPriceMinor, prorationMinor, remainingBasisPoints, periodStartMs, periodEndMs, computedAtMs, currency }` |
| `suspendedAt` / `canceledAt` / `revokeAtMs` | Timestamp? / Timestamp? / int? | `revokeAtMs` is the period end at which a cancelled plan stops |
| `lastInvoiceEventId` / `lastFailureEventId` / `lastCancelEventId` | string? | idempotency per event family |

Exactly one **non-terminal** subscription per `orgId`.

`invoices/{invoiceId}` — owned by Billing. The id is **`inv_<providerEventId>`**, deterministic, so a
replayed webhook cannot create a duplicate invoice.

| Field | Type | Notes |
|---|---|---|
| `invoiceId` / `orgId` | string | |
| `number` | string | human-facing, unique per provider |
| `status` | string | `draft` \| `open` \| `paid` \| `void` \| `uncollectible` |
| `periodStart` / `periodEnd` | Timestamp | plus `periodStartMs` / `periodEndMs` |
| `lines` | array<map> | `{ description, quantity, unitAmountMinor, amountMinor }` |
| `subtotalMinor` / `taxMinor` / `totalMinor` | int | **`taxMinor` is always `0`** — there is no tax engine |
| `currency` | string | ISO 4217 |
| `paidAt` | Timestamp? | |
| `providerEventId` | string | the webhook event that produced it |

`entitlements` is documented in §3.18 (it is also top-level).

### 3.17 Payments

`payment_intents/{intentId}` — written by `createPaymentIntent` only.

| Field | Type | Notes |
|---|---|---|
| `orgId` | string | |
| `planId` | string | resolved from the server-side catalog |
| `amountMinor` / `currency` | int / string | frozen at creation |
| `chain` | string | `fiat` \| `evm` \| `solana` |
| `chainId` / `tokenAddress` / `assetDecimals` | int? / string? / int? | `chainId` is EVM only; `tokenAddress` is `null` for a **native** asset on either chain; `assetDecimals` is 18 (EVM native), the cluster's configured native decimals (**9** by default and in the shipped config), or the token's decimals |
| `asset` | string | **server-derived canonical label**, never the raw client string: the chain's native symbol (`ETH`, `SOL`), the token symbol, or the fiat currency code |
| `recipient` / `genesisHash` | string? | EVM recipient; Solana cluster identity |

**Native SOL is supported end-to-end (Rev 1.4).** A Solana intent created with `asset: "SOL"` or `"NATIVE"`
stores `tokenAddress: null`, `assetDecimals: 9`, `asset: "SOL"`. Verification then takes the native path in
both the observer and the validator:

- `observeSolanaTransfer` with `mint: null` resolves the recipient's account index from the **parsed**
  transaction, computes `postBalances[i] - preBalances[i]` (lamports), and additionally requires a parsed
  **`SystemProgram.transfer` whose `destination` is the intent recipient** — a balance increase alone
  (e.g. a rent refund) is not a payment.
- `validateSolanaSettlement` refuses when `expected.mint === null` and either the observation is an SPL
  delta or `nativeTransferToRecipient !== true` (`PAYMENT_VERIFICATION_FAILED / native_transfer_missing`),
  and still enforces exact lamports (`SOLANA_MAX_ATOMIC = 2^64 − 1`) and commitment depth.

The EVM native path is unchanged and shares the same `tokenAddress: null` representation.
| `status` | string | **`PENDING` \| `SETTLED` \| `FAILED` \| `EXPIRED`** (uppercase, `INTENT_STATUSES`) |
| `expiresAtMs` | int | creation + 1 h (`PAYMENT_INTENT_TTL_MS`) |
| `subscriptionPeriodDays` | int | copied from `plan.intervalDays` |
| `settledTransactionId` / `settledAmountAtomic` / `confirmations` | string? / string? / int? | written on settlement |
| `createdBy` / `correlationId` | string | |

**Contract correction (pre-production migration).** Rev 1.2 of this document specified a lowercase
six-value enum (`created│pending│requires_action│succeeded│failed│expired`) and a nested
`quote { asset, amountAtomic, decimals }`. The implementation has always used the uppercase four-value
enum and flat asset fields, so the document is wrong, not the code. Migration: there is no deployed
tenant and no production data, so the correction is a documentation edit plus a fixture rename; any
fixture written against the old enum must be rewritten, not translated.

`payment_transactions/{transactionId}` — **two roles, one collection**:

1. **Ledger row** for a settled or refunded payment (`kind` absent): `{ intentId, chain, txHash,
   blockRef, status: "SETTLED" | "REFUNDED", amountMinor, currency, amountAtomic (string), confirmations,
   entitlementKeys, details, settledAtMs, verifiedAt, createdBy }`. The **document id is the replay
   guard**: `evm:<chainId>:<txHash>`, `solana:<genesisHash>:<signature>`, `fiat:<provider>:<eventId>`.
2. **Fiat webhook event log** (`kind: "fiat_webhook_event"`): `{ transactionId, kind, provider,
   providerEventId, eventKind, status, orgId, attempts, event { kind, occurredAtMs, amountMinor, currency,
   planKey, intentId, subscriptionId, raw }, result, correlationId }`. Id:
   **`fiat-event_<sha256(provider + "\n" + eventId) first 32 hex>`**.

Event-log states and their meaning:

| Status | Meaning | Retry? |
|---|---|---|
| `RECEIVED` | claimed by a delivery that is in flight (or crashed mid-processing) | a second delivery is treated as a duplicate and acknowledged with 200; a crashed claim is completed by the next delivery after the operator marks it, or by time |
| `PROCESSED` | terminal success | no — duplicates return 200 without reprocessing |
| `IGNORED` | terminal: recognised but deliberately not applied (e.g. an event that arrives before the invoice it needs) | no |
| `FAILED` | the handler threw after verification | **yes** — the next delivery re-claims it (`status → RECEIVED`, `attempts + 1`) |

A `FAILED` event is the only one a provider retry can revive, which is why a business rejection returns
200/`IGNORED` and a transient internal failure returns 5xx/`FAILED`: the status code decides whether the
provider's retry policy is the recovery mechanism.

### 3.18 Entitlements

`entitlements/{entitlementId}` — top-level, owned by Entitlements, written only by server paths.

| Field | Type | Notes |
|---|---|---|
| `orgId` | string | **required** — the tenant |
| `scope` | string | `org` \| `user` |
| `uid` | string? | **required when `scope == "user"`**, forbidden otherwise |
| `key` | string | one of the 16 canonical keys (§3.18.1). **The stored field is `key`, not `featureKey`.** |
| `source` | string | `plan` \| `payment` \| `plan_change` \| `manual` \| `promotion` \| `support` \| `trial` |
| `status` | string | `active` \| `revoked` — the check reads this, not a boolean |
| `planId` | string? | which plan granted it, when the source is a plan or payment |
| `intentId` / `transactionId` | string? | payment provenance |
| `quotaRemaining` | int? | **the metered allowance, a flat field — not `quota: { key, units }`** |
| `grantedAt` | Timestamp | |
| `expiresAt` / `expiresAtMs` | Timestamp? / int? | both are written; the scheduler reads `expiresAtMs` |
| `revokedAt` | Timestamp? | |
| `grantedBy` | string | uid or `system:<job>` |

#### 3.18.1 Quota rides on the capability key (ADR-013)

A metered allowance is stored **on the entitlement document that already gates the capability**:

```json
{ "entitlementId": "ent_ab12…", "key": "intelligence.cloud", "scope": "org",
  "orgId": "o_01J…", "status": "active", "source": "payment", "planId": "pro",
  "quotaRemaining": 2000000, "expiresAtMs": 1793491200000 }
```

The **plan** carries `quota: { key, units }` (`PlanDefinition`); the **entitlement document** carries a
flat `quotaRemaining` integer. That asymmetry is deliberate: the plan says which key owns the allowance,
the granted document says how much is left. Writing `quota: { key, units }` onto the entitlement is a
documentation artefact of an earlier draft — the code has never written it, and §14 of
`docs/COMMERCE.md` records the correction.

There is **no** separate `inference.tokens.monthly` entitlement. It was retired: granting two keys for
one capability made the alias impossible to delete, and a plan that grants `intelligence.cloud` but
forgets the token key produces a customer who can call the API and cannot pay for it. The plan's
`quota.key` must equal the capability key it rides on — a mismatch is a write error, not a silent second
meter.

The 16 canonical entitlement keys (`CANONICAL_ENTITLEMENT_KEYS` in `functions/src/billing/plans.ts`) are
the **only** keys a plan may grant:

```
intelligence.local      intelligence.cloud        intelligence.multimodal
knowledge.storage       knowledge.semantic_search documents.advanced
agents.create           agents.execute            workflows.create
workflows.execute       integrations.connect      analytics.advanced
organization.members    organization.audit        enterprise.sso
payments.crypto
```

**Invariant: no `inference.*` entitlement key may exist.** The namespace is retired as a capability
namespace. `inference.tokens` survives only as a *usage metric name* (a meter label); the words also
appear in unrelated identifiers — the `inference.create` permission, the `inference.create` trace span,
and the `inference.fallback` audit action — none of which is an entitlement key. The three namespaces
(capability, metric, identifier) are distinct and the regression test only guards the first. Regression test:
`functions/test/unit/plans.test.ts` (it asserts every granted key is canonical and that no plan grants
an `inference.*` key). That distinction — metric vs entitlement — is the one that keeps getting
confused, so it is stated in both places.

#### 3.18.2 Access rules

1. `scope == "user"` **requires** `uid`; `scope == "org"` **must not** carry one.
2. Client read: `scope == "org"` → any active member; `scope == "user"` → that uid (plus platform
   admin). Client write: **never**.
3. Effective entitlement = f(system roles, plan, grants, revocations), **recomputed on every request**.
   There is **no cache**: `checkEntitlement` reads the entitlement collection each call and
   `functions/src/lib/authz-firestore.ts` holds no TTL layer. The performance implication is direct — one
   Firestore query per gated operation, bounded by the 20 s callable timeout — and it is the price paid
   for never serving a revoked entitlement from a stale map. A materialised `effectiveEntitlements`
   collection is **not** part of the contract: a stale cache document is indistinguishable from a
   revocation.
4. There is no org-scoped entitlements subcollection; the duplicate was removed by D-1.

#### 3.18.3 Enforcement map

Which nine keys gate which callables, and what a missing key does (deny, degrade, or a MiB ceiling), is
the table in `docs/COMMERCE.md` §2.3. The invariant is recorded there: only **new capability use** is
gated; ordinary reads and deletion paths are not, and `knowledge.storage` accounting lives on
`organizations/{orgId}.knowledgeStorageBytes` (§3.2).

### 3.19 Notifications

`notifications/{notificationId}` — written by `createNotification` only. Id:
**`ntf_<sha256(uid + "\n" + kind + "\n" + idempotencyKey) first 28 hex>`**, deterministic, so a retried
producer cannot produce two rows.

| Field | Type | Notes |
|---|---|---|
| `notificationId` / `uid` | string | recipient |
| `orgId` | string? | present when the notification belongs to a tenant |
| `kind` | string | one of the **nine** template kinds (`docs/NOTIFICATIONS.md` §1) — plus the digest marker's `"digest"`, which is not a template |
| `category` | string | `billing` \| `agents` \| `security` \| **`product`** |
| `title` / `body` | string | **plain text**, rendered from a typed template |
| `data` | map | template parameters (ids, amounts) for deep links |
| `channels` | map | `{ inApp: bool, email: "pending"\|"sent"\|"failed"\|"skipped"\|"no_address"\|"not_configured", emailMessageId?, emailReason?, **push: "pending"\|"sent"\|"skipped"\|<reason>** }` |
| `idempotencyKeyHash` | string | hash of the producer's key |
| `readAt` | Timestamp? | set by the recipient |

Per-user preferences live on `users.notificationPrefs` (§3.1), not in a subcollection. The gating rules
(security always in-app, quiet hours suppress email/push only) are `docs/NOTIFICATIONS.md` §3.

### 3.19.1 `digest_markers/{markerId}` (B7)

The daily digest does not write a notification to the inbox. It claims a marker in its **own
server-only collection** (`allow read, write: if false`), so it cannot be counted as unread and cannot
be confused with an inbox document:

| Field | Value |
|---|---|
| `markerId` | `dgst_` + first 28 hex of `sha256("<uid>\n<dayKey>")` (`digestDocumentId`) |
| `uid` | recipient |
| `orgId` | `null` |
| `category` | `"agents"` |
| `data` | `{ dayKey, total }` |
| `readAt` | set at creation |
| `channels` | `{ inApp: false, email: …, push: … }` — outcome of each channel, updated after send |
| `createdAt` / `updatedAt` | Timestamp |

Creation with `.create()` is the same-day dedupe: a race loses to `already-exists` and the run returns
`skipped_duplicate`. A crash after the claim loses that day's digest — at-most-once per day,
documented in `docs/NOTIFICATIONS.md` §6. The source file's header comment still says
`notifications/{digestId}`; the code (and this section) is the contract — B7 moved it.

### 3.20 Audit

`audit_events/{eventId}` — append-only, hash-chained per tenant per day.

| Field | Type | Notes |
|---|---|---|
| `orgId` | string | |
| `action` | string | `membership.role.changed`, `agent.run.denied`, `payment.verified`, … |
| `actor` | map | `{ type: "user"\|"system"\|"admin", uid?, sessionId? }` |
| `target` | map | `{ type, id }` |
| `before` / `after` | map? | redacted diffs, allowlisted keys only |
| `ip` / `userAgent` | string? | truncated/hashed per privacy policy |
| `traceId` | string | |
| `prevHash` / `hash` | string | sha256 over canonical JSON + `prevHash` |
| `dayBucket` | string | `YYYY-MM-DD` |

No update or delete path exists in application code. Retention deletion is a scheduled job that
writes a **tombstone event into `audit_events` itself** (`action: "audit.retention.tombstone"`,
`target: {type: "audit_range", id: dayBucket}`) — there is no separate tombstone collection in v1.
That keeps the chain verifiable across a deletion.

Break-glass and admin support sessions are recorded as `audit_events` with
`action: "admin.break_glass.opened"` / `"admin.elevation.granted"` and the session details in
`after`. A `breakGlass` collection is **not part of contract v1**; the audit record is the
authoritative artifact and is what expiry checks read.

### 3.21 Administration

`platformAdmins/{uid}` — `{ grantedBy, grantedAt, scope: array<string>, expiresAt? }`. Global, not
org-scoped, and therefore the only collection whose reads are restricted by a hardcoded admin claim
check in rules rather than by org membership.

### 3.21.1 `platform_incidents/{incidentId}`

Server-only writes; platform admins may read. The public banner never reads the collection from a
client — `getStatusSummary` (HTTPS, tenant-free) projects only `status`, `affectedServices`, and
`activeIncidents`.

| Field | Type | Notes |
|---|---|---|
| `incidentId` | string | == doc id |
| `title` | string | 3–160 chars |
| `severity` | string | `minor` \| `major` \| `critical` |
| `status` | string | `investigating` \| `identified` \| `monitoring` \| `resolved` |
| `affectedServices` | array<string> | 1–10 entries, each ≤ 40 chars |
| `timeline` | array<map> | `{ at, status, message, authorUid }`, append-only, capped at the **last 50** entries |
| `postmortemUrl` | string? / null | URL ≤ 500 chars |
| `createdBy` | string | uid |
| `createdAt` / `updatedAt` | Timestamp | |

### 3.21.2 `platform_config/{key}`

Callable-only: clients cannot read or write the collection. Two document families share it.

Feature flags (`setFeatureFlag`):

| Field | Type | Notes |
|---|---|---|
| `key` | string | == doc id; lowercase dotted, 3–64 chars |
| `value` | bool \| string \| number | string ≤ 200 chars |
| `valueType` | string | `typeof value` |
| `isPublic` | bool | only `isPublic: true` flags are returned by `getClientConfig` |
| `scope` | string | `platform` \| `org` |
| `orgId` | string? / null | required only when `scope == "org"` |
| `updatedBy` | string | uid |
| `updatedAt` | Timestamp | |

Reserved document `platform_config/model_providers` (`configureModelProviders`, platform scope):

| Field | Type | Notes |
|---|---|---|
| `key` | string | `"model_providers"` |
| `scope` | string | `"platform"` |
| `isPublic` | bool | `false` |
| `providers` | array<map> | 1–20 entries of `{ provider: "vertex"\|"openai"\|"anthropic"\|"local", modelId?, secretRef?, enabled }` |
| `updatedBy` / `updatedAt` | string / Timestamp | |

`secretRef` here is an **environment-variable name** (`/^[A-Z][A-Z0-9_]{2,63}$/`), not a Secret
Manager resource — the only place in the contract where that is true. Any other key matching
`/key|token|password|secret$/i` is rejected with `DOCUMENT_INVALID / raw_secret_rejected`; an org-scope
configuration writes `model_profiles/provider_<orgId>_<provider>` instead.

---

### 3.22 Search — no collection

`searchOrg` (see `docs/SEARCH.md`) adds **no collection and no index**. It reads the six existing kinds
(`conversations`, `documents`, `tasks`, `agents`, `workflows`, `collections`) with
`where("orgId","==",…)`, optionally `projectId`/`collectionId`/`updatedAt >=`, `orderBy("updatedAt","desc")`.

Bounds that matter to the data model:

| Bound | Value | Effect |
|---|---|---|
| per-kind `count()` guard | 20 000 | a larger filtered set refuses with `DOCUMENT_TOO_LARGE / search_kind_too_large` |
| documents read per kind | 400 | only the 400 most recently updated candidates are scored |
| documents read per request | 2 000 | kinds after the cap are skipped and `truncated` is set |
| body chars read per document | 20 000 | `knowledge_chunks` is **not** searched; only the document's own text fields |

No denormalized search field exists, so an org with more than 20 000 documents of one kind needs a project,
collection or date filter to search it at all. There is no composite index beyond what §4 lists — the
`orgId + updatedAt` pairs are already covered.

### 3.23 Rate limiting and abuse (`rate_limits`, `abuse_flags`)

Both are server-only; neither has a client read (global deny applies). They exist to make limits and
abuse detection durable across instances.

`rate_limits/{u_<uid>}` and `rate_limits/{o_<orgId>}` — one token bucket per identity, per tier is
*not* a separate document (the tier is decided at charge time by `bucketSpecFor`):

| Field | Type | Notes |
|---|---|---|
| `windowStartMs` | int | last refill anchor |
| `tokens` | number | fractional tokens remaining (never below 0) |
| `capacity` | number | bucket capacity for the last tier charged |
| `refillPerMs` | number | `capacity / 60 000` for per-minute tiers, `capacity / 3 600 000` for hourly |
| `updatedAtMs` | int | last charge |
| `lastSignal` | string? | `allow` or `deny`, when the caller supplied one |

Charged inside one transaction for both the user and the org bucket. The tier table lives in
`docs/ERROR_TAXONOMY.md` §4.1; the collection name is `rate_limits`, not `rateLimits`.

`abuse_flags/{u_<uid>}` — written by the hourly `detectAbuse` sweep; **advisory only**, never an
enforcement action:

| Field | Type | Notes |
|---|---|---|
| `key` | string | `u_<uid>` (== doc id) |
| `uid` | string | flagged user |
| `reasons` | array<string> | any of `rate_limit_rejections`, `auth_failures`, `failed_payments` |
| `counts` | map | `{ rate, auth, payments }` as counted in the window |
| `firstSeenAt` / `updatedAt` | Timestamp | |
| `enforcement` | string | always `"none"`; `setUserStatus` remains the only ban path |

Thresholds (from `guards/abuse.ts`): more than 20 rate-limit rejections/hour, 10 or more auth
failures/hour, 5 or more failed payments/24 h. A flag also raises an `operations_alert` to platform
admins with an `abuse:<key>:<day>` idempotency key.

### 3.24 Enterprise SSO (`sso_configs`, `sso_states`)

Both are server-only (`allow read, write: if false`). Full behaviour, threat notes and gaps:
`docs/SSO.md`.

`sso_configs/{orgId}`:

| Field | Type | Notes |
|---|---|---|
| `orgId` | string | == doc id |
| `issuer` | string | normalized discovery issuer |
| `clientId` | string | OIDC client id |
| `secretRef` | string | Secret Manager **version** resource; the only credential stored |
| `allowedDomains` | array<string> | lowercased, 1–10, each backed by a verified claim (§3.2.2) |
| `enforced` | bool | password refusal policy for these domains |
| `subjectBindings` | map | `sub_<sha256(subject)[:32]>` → uid; server-written, cleared by `configureSso.clearSubjectBindings` |
| `provider` | string | `"oidc"` |
| `updatedBy` | string | uid |
| `updatedAt` / `createdAt` | Timestamp | |

`sso_states/{sst_<sha256(state) first 32>}`:

| Field | Type | Notes |
|---|---|---|
| `stateHash` | string | full `sha256(state)` |
| `nonceHash` | string | full `sha256(nonce)` |
| `uid` | string? / null | initiator when signed in |
| `orgId` | string | tenant |
| `redirectUri` | string | used verbatim in the token exchange |
| `codeVerifier` | string | PKCE S256 verifier (server-only, single use) |
| `provider` | string | `"oidc"` |
| `expiresAtMs` | int | `createdAtMs + 600 000` |
| `usedAtMs` | int? / null | set once in the consume transaction |
| `createdAtMs` | int | |

### 3.25 Voice (`voice_consents`, module K)

Voice is implemented server-side and has **no rules block** — `voice_consents` falls through to the
global deny, so it is server-only (the Admin SDK is unaffected). The web UI does not exist yet.

`voice_consents/{uid}` — one consent record per user, written by `setVoiceConsent` only:

| Field | Type | Notes |
|---|---|---|
| `uid` | string | == doc id |
| `orgId` | string | org in which consent was given (the caller must be a member) |
| `granted` | bool | the decision |
| `policyVersion` | string | `VOICE_CONSENT_POLICY_VERSION` (`"2026-01"`) |
| `grantedAtMs` | int? / null | `null` when revoked |
| `updatedAtMs` | int | |

A malformed document (non-boolean `granted`, missing `policyVersion`) grants **nothing**;
`consentDecision` refuses `voice_consent_required` when absent or not granted, and
`voice_consent_policy_changed` when the stored version differs from the current policy. Consent is
audited as `voice.consent.granted` / `voice.consent.revoked`.

Callables (all signed-in members; no client API keys exist):

| Callable | Request (strict) | Timeout / memory | Rate tier | Response |
|---|---|---|---|---|
| `setVoiceConsent` | `{ orgId, granted }` | 30 s / 256 MiB | none (audited write) | `{ granted, policyVersion, grantedAtMs, updatedAtMs }` |
| `transcribeAudio` | `{ orgId, storagePath, languageCode, diarization? }` | 120 s / 1 GiB | `callable.write` | `{ text, segments, languageCode, confidence?, audio {storagePath, contentType, sizeBytes, durationMs}, signedUrl, signedUrlUnavailableReason? }` |
| `synthesizeSpeech` | `{ orgId, text, voiceId, languageCode, format: "mp3"\|"wav"\|"ogg" }` | 60 s / 512 MiB | `callable.write` | `{ voiceId, format, contentType, bytes, storagePath, audioBase64, inlineUnavailableReason?, signedUrl, signedUrlUnavailableReason? }` |
| `listVoices` | `{ orgId }` | 30 s / 256 MiB | `callable.read` | `{ provider, configured, voices, fetchedAtMs }` |

Both transcribe and synthesize require current consent; transcribe additionally checks that the object
path resolves to the same `orgId` (`org_mismatch`) and that the object is audio within limits.

Limits (from `functions/src/voice/types.ts`): `VOICE_MAX_AUDIO_BYTES = 25 MiB`,
`VOICE_MAX_DURATION_MS = 600 000`, `VOICE_MAX_TTS_CHARS = 5 000` (`DOCUMENT_TOO_LARGE / text_too_long`),
`VOICE_SIGNED_URL_TTL_MS = 900 000` (15 minutes), inline audio only up to
`VOICE_INLINE_AUDIO_MAX_BYTES = 2 MiB`, probe window `VOICE_PROBE_WINDOW_BYTES = 1 MiB`. Language must
be one of the 13 allowlisted BCP-47 codes (`language_not_allowed`). Audio content types:
`audio/wav`, `audio/x-wav`, `audio/mpeg`, `audio/ogg`, `audio/webm`, `audio/mp4`.

Provider selection: `AURELITH_STT_PROVIDER` / `AURELITH_TTS_PROVIDER` (`google_speech` or `disabled`);
`disabled` throws `ConfigurationError` naming the variable — never a fake transcript. Project/location
come from `AURELITH_SPEECH_PROJECT` / `AURELITH_SPEECH_LOCATION` (model: `AURELITH_SPEECH_MODEL`).
Provider failures map to `MODEL_UNAVAILABLE` (`stt_provider_failed` / `tts_provider_failed`).

Retention is real: the daily `purgeExpiredData` job sweeps `orgs/{orgId}/voice/` using
`isVoiceArtefactExpired` (`now - updatedAt >= retentionDays * 24h`, boundary inclusive),
`normaliseVoiceRetentionDays` (clamp 1–365, default 30) and `voiceRetentionDaysFromEnv`
(`AURELITH_VOICE_RETENTION_DAYS`), capped at `VOICE_PURGE_MAX_OBJECTS_PER_ORG = 500` per org and tick.
Signed URLs expire in 15 minutes.

---

## 4. Composite indexes

> **generated from `firestore.indexes.json` — do not hand-edit; regenerate.**
> Snapshot 25 composite indexes, 4 field overrides; every index is `queryScope: COLLECTION`.

| # | Collection group | Query scope | Fields (in order) |
|---|---|---|---|
| 1 | `memberships` | COLLECTION | `status` ASC, `__name__` ASC |
| 2 | `memberships` | COLLECTION | `roleId` ASC, `__name__` ASC |
| 3 | `audit_events` | COLLECTION | `chainScope` ASC, `seq` DESC |
| 4 | `usage_events` | COLLECTION | `orgId` ASC, `period` ASC, `metric` ASC |
| 5 | `usage_events` | COLLECTION | `uid` ASC, `period` ASC |
| 6 | `payment_intents` | COLLECTION | `orgId` ASC, `createdAt` DESC |
| 7 | `payment_intents` | COLLECTION | `createdBy` ASC, `status` ASC |
| 8 | `payment_transactions` | COLLECTION | `orgId` ASC, `settledAtMs` DESC |
| 9 | `entitlements` | COLLECTION | `scope` ASC, `orgId` ASC |
| 10 | `entitlements` | COLLECTION | `scope` ASC, `uid` ASC |
| 11 | `conversations` | COLLECTION | `orgId` ASC, `updatedAt` DESC |
| 12 | `conversations` | COLLECTION | `orgId` ASC, `createdBy` ASC, `updatedAt` DESC |
| 13 | `projects` | COLLECTION | `orgId` ASC, `updatedAt` DESC |
| 14 | `projects` | COLLECTION | `orgId` ASC, `status` ASC |
| 15 | `tasks` | COLLECTION | `orgId` ASC, `assigneeUid` ASC, `status` ASC |
| 16 | `tasks` | COLLECTION | `orgId` ASC, `status` ASC, `createdAt` DESC |
| 17 | `documents` | COLLECTION | `orgId` ASC, `status` ASC |
| 18 | `knowledge_chunks` | COLLECTION | `orgId` ASC, `documentId` ASC, `chunkIndex` ASC |
| 19 | `agents` | COLLECTION | `orgId` ASC, `status` ASC |
| 20 | `agent_runs` | COLLECTION | `orgId` ASC, `createdAt` DESC |
| 21 | `workflow_runs` | COLLECTION | `orgId` ASC, `createdAt` DESC |
| 22 | `inference_executions` | COLLECTION | `orgId` ASC, `createdAt` DESC |
| 23 | `notifications` | COLLECTION | `uid` ASC, `createdAt` DESC |
| 24 | `organizations` | COLLECTION | `slug` ASC |
| 25 | `inference_executions` | COLLECTION | `status` ASC, `startedAtMs` ASC |

### 4.1 Field overrides

| # | Collection group | Field | Scopes enabled |
|---|---|---|---|
| 1 | `memberships` | `uid` | COLLECTION, COLLECTION_GROUP |
| 2 | `memberships` | `email` | COLLECTION, COLLECTION_GROUP |
| 3 | `audit_events` | `orgId` | COLLECTION, COLLECTION_GROUP |
| 4 | `payment_transactions` | `txHash` | COLLECTION, COLLECTION_GROUP |

### 4.2 Commentary (hand-written, not generated)

- **`messages` is absent on purpose.** History is read through
  `conversations/{conversationId}/messages` with `orderBy(createdAt)` and no composite filter, which the
  automatic single-field index serves. A project-wide message feed would need a collection-group index
  and must be added to the JSON first.
- **`memberships` is still indexed on the legacy scalar role field.** Per ADR-008 membership carries
  `roleIds: string[]`; the replacement is an array-contains index on `roleIds`. Both the field and this
  index are being changed by the backend — ADR-008 is the target, the JSON is the current state.
- **`usage_events` is indexed by `period`**, not the contract's `billingPeriod`; the backend is
  aligning the field name (see §3.15).
- **`entitlements` is indexed by `scope + orgId` and `scope + uid`** — the exact shapes the rules
  assume, which is why `scope` is a required field (§3.18).
- **`audit_events` is indexed by `chainScope + seq` descending** — the hash chain is read per
  `(orgId, dayBucket)` scope in sequence order, and `chainScope` is the concatenated scope key.
- **`organizations` is indexed by `slug`** for the public/org-lookup path.
- Array-contains queries need their own indexes (`memberships.roleIds array-contains` after ADR-008;
  `tasks.labels array-contains` if label filtering ships). Range-plus-array combinations are avoided by
  design — redesign the query before adding an index.
- Every index must exist before the code that issues the query deploys. A missing index surfaces as
  `DATABASE_UNAVAILABLE` with a `FAILED_PRECONDITION` cause (`DEPLOYMENT.md` §2.1, §5.2).

## 5. Storage layout (canonical)

Storage is tenant-scoped and deny-by-default, exactly like Firestore. `storage.rules` (160 lines)
implements the prefixes below with **no public reads**; a path not listed is unreachable.

| Prefix | Client write | Client read | Limits | Purpose |
|---|---|---|---|---|
| `orgs/{orgId}/documents/{documentId}/{fileName}` | **allowed** — contributor tier (`org.owner`\|`org.admin`\|`org.member`\|`project.editor`) | any active member | `< 50 MiB`; pdf, docx, xlsx, txt, md, csv, png, jpeg, webp | uploaded source document; the `documents/{documentId}` record carries checksum and status |
| `orgs/{orgId}/voice/{fileName}` | **allowed** — contributor; flat (one file-name segment) | any active member | `<= 25 MiB`; audio/mpeg, audio/wav, audio/x-wav, audio/ogg, audio/webm, audio/mp4 | voice artefact (upload for transcription, server-written TTS output) |
| `orgs/{orgId}/images/{documentId}/{fileName}` | **allowed** — contributor | any active member | `< 20 MiB`; png, jpeg, webp | extracted document image |
| `orgs/{orgId}/videos/{documentId}/{fileName}` | **allowed** — contributor | any active member | `< 200 MiB`; video/mp4, video/webm | extracted document video |
| `orgs/{orgId}/collections/{collectionId}/{batch}` | **server-only** | **server-only** | bounded by the ingest job | chunk batches emitted by the pipeline |
| `users/{uid}/avatars/{fileName}` | **allowed** — self only | self only | `< 2 MiB`; png, jpeg, webp | profile avatar |
| `users/{uid}/exports/{fileName}` | **server-only** | **server-only** (15-minute signed URL) | bounded by the export job | account export bundle |
| `orgs/{orgId}/exports/{exportId}` | **server-only** | **server-only** (signed URL) | bounded by the export job | org export bundle; TTL-deleted |

Contract rules:

1. **Global deny first:** `match /{allPaths=**} { allow read, write: if false; }` precedes every allow.
   A path outside the eight prefixes is unreachable.
2. **There is no public prefix in v1.** Every object is authenticated and tenant-scoped.
3. **Tenant comes from the path and must agree with a membership.** For `orgs/{orgId}/…`, rules resolve
   `organizations/{orgId}/memberships/{request.auth.uid}` and require `status == 'active'` with a
   non-empty `roleIds`. Guessing an `orgId` must not be enough to reach another tenant's objects.
4. **Content type and size are enforced in rules**, not only in the app. Matching is exact
   (`type == '…'`), so `image/svg+xml` is not accepted by an `image/` prefix rule. Voice is the one
   inclusive boundary (`<= 25 MiB`); every other prefix uses `<`.
5. **No client may declare an `orgId` that differs from the path**, and no callable may write outside
   the resolved tenant prefix — the Admin SDK bypasses rules, so that check lives in
   `functions/src/lib/authz.ts` (and, for voice, in `parseVoiceStoragePath`).
6. **Deletion follows the document.** Removing `documents/{documentId}` removes
   `orgs/{orgId}/documents/{documentId}/`; an object with no document is swept nightly.

**Correction to earlier revisions:** the old text said "four prefixes" and then listed a fifth
(`users/{uid}/exports`) as drift. The shipped rules have eight, including voice/images/videos, and
`users/{uid}/exports` is an explicit deny — all are listed above.

## 6. Security rules policy (deny-by-default)

Shape of the deployed policy, not the literal file:

```
rules_version = '2';
service cloud.firestore {
  match /databases/{db}/documents {
    match /{document=**} { allow read, write: if false; }        // global deny
    // explicit per-collection allows follow, each requiring:
    //   signedIn() && emailVerified()
    //   memberOf(resource.data.orgId) for reads  (field-based: top-level paths carry no tenant)
    //   memberOf(request.resource.data.orgId) for writes
    //   permission(p) resolved from roles
    //   immutableOrgId() / immutableFields() / ownership checks
    //   field allowlist on create/update (no ghost fields)
  }
}
```

Non-negotiable rule properties:

1. **Signed-in + verified email** for every non-public read.
2. **Field-based membership check** per operation. Because top-level collections do not encode the
   tenant in the path, `memberOf()` takes `resource.data.orgId` (read) or
   `request.resource.data.orgId` (write) and reads
   `organizations/$(orgId)/memberships/$(uid)` requiring `status == 'active'`.
3. **`orgId` immutability**: `request.resource.data.orgId == resource.data.orgId` on every update.
4. **Field allowlists** on writes (`request.resource.data.keys().hasOnly([...])`) so a client cannot
   set `orgId`, `status` on payments, `costMinor`, `roleIds`, or audit fields.
5. **No client writes to authoritative collections**: `subscriptions`, `invoices`, `entitlements`,
   `payment_intents`, `payment_transactions`, `usage_events`, `inference_executions`, `audit_events`,
   `workflow_runs`, `agent_runs`, `knowledge_chunks`, `knowledge_indexes`, `agent_versions`,
   `workflow_versions`, plus the server-owned `usageCounters` field on the org/user document (blocked by
   `noPrivilegedFields()`). There is exactly one document per record — no org-scoped mirror (D-1). All are written only by Cloud Functions; clients create
   intents through callable endpoints.
6. **`platformAdmins` and `permissions` are read-only to clients**, and `platformAdmins` reads
   additionally require an allowlisted admin claim.
7. **Storage rules implement §5 exactly**: four prefixes, deny-by-default, membership resolved from the
   path, per-prefix content-type and size limits, no public reads.
8. **Deny is exhaustive**: a new collection without an explicit `match` block is inaccessible by
   construction, and CI fails if a collection appears in code without a rules test.


### 6.1 Required rule blocks (coverage list — D-6)

Every collection and subcollection below **must** have its own explicit `match` block. Anything not
listed inherits the global deny and is unreachable by clients: that is the intended failure mode, not
an oversight.

**Org subcollections** (tenant from the path *and* from the `orgId` field):

| Path | Client read | Client write |
|---|---|---|
| `organizations/{orgId}` | member (or platform admin) | org admin, restricted fields |
| `organizations/{orgId}/memberships/{uid}` | self, org admin, platform admin | none — callables only |
| `organizations/{orgId}/roles/{roleKey}` | member | none — admin-managed through callables |
| `organizations/{orgId}/invitations/{inviteId}` | org admin | none — acceptance is a callable |
| `organizations/{orgId}/policy/{policyId}` | member | org admin, versioned and audited |
| `organizations/{orgId}/teams/{teamId}` | member | org admin |

**Top-level, org-owned collections** (tenant from the `orgId` field):

| Path | Client read | Client write |
|---|---|---|
| `projects/{projectId}` | org member | org admin / project editor; `orgId` immutable |
| `conversations/{conversationId}` | participant | author; `orgId`/`projectId` immutable |
| `conversations/{conversationId}/messages/{messageId}` | participant | author; append-only |
| `documents/{documentId}` | org member | contributor; server owns `status`/`checksum` |
| `collections/{collectionId}` | org member, respecting `egressPolicy` | contributor |
| `knowledge_chunks/{chunkId}` | org member | **none** — server-only |
| `knowledge_indexes/{indexId}` | org member | **none** — server-only |
| `tasks/{taskId}` | project member | contributor |
| `agents/{agentId}` | org member | contributor (draft) / admin (publish) |
| `agent_versions/{versionId}` | org member | **none** after create — immutable |
| `agent_runs/{runId}` | org member | **none** — server-only |
| `workflows/{workflowId}` | org member | contributor |
| `workflow_versions/{versionId}` | org member | **none** after create — immutable |
| `workflow_runs/{runId}` | org member | **none** — server-only |
| `integrations/{integrationId}` | org admin / platform admin | admin, but `secretRef` is immutable to clients and a create must be `disconnected` with no `secretRef` |
| `integration_states/{stateId}` | **none** | **none** — server-only |
| `integration_deliveries/{deliveryId}` | platform admin | **none** — server-only |
| `digest_markers/{markerId}` | **none** | **none** — server-only (B7) |
| `sso_configs/{orgId}` | **none** | **none** — server-only |
| `sso_states/{stateId}` | **none** | **none** — server-only |
| `rate_limits/{bucketKey}` | **none** — no block; global deny applies | **none** — Admin SDK only |
| `abuse_flags/{flagKey}` | **none** — no block; global deny applies | **none** — Admin SDK only |
| `voice_consents/{uid}` | **none** — no block; global deny applies | **none** — Admin SDK only |
| `legal_holds/{holdId}` | **none** — no block; global deny applies | **none** — Admin SDK only |
| `platform_incidents/{incidentId}` | platform admin | **none** — server-only |
| `platform_config/{key}` | **none** | **none** — callable-only |
| `deletion_tombstones/{uidHash}` | platform admin | **none** — server-only |
| `model_profiles/{modelId}` | org member | org admin |
| `inference_executions/{executionId}` | org admin | **none** — server-only |
| `usage_events/{eventId}` | org admin | **none** — server-only |
| `subscriptions/{subscriptionId}` | org member | **none** — server-only |
| `invoices/{invoiceId}` | org admin | **none** — server-only |
| `entitlements/{entitlementId}` | member (`scope=org`) / self (`scope=user`) | **none** — server-only |
| `payment_intents/{intentId}` | org admin | **none** — created through a callable |
| `payment_transactions/{transactionId}` | org admin | **none** — server-only |
| `notifications/{notificationId}` | recipient | recipient may set `readAt` only |
| `audit_events/{eventId}` | platform admin only | **none** — append-only, server-written |

**Fields, not collections** (covered by the field allowlist on the owning document, not by a
subcollection block):

| Field | On | Client read | Client write |
|---|---|---|---|
| `usageCounters[period][metric]` / `[period]["reserved.<metric>"]` | `organizations/{orgId}`, `users/{uid}` | org admin (own org); self (own map) | **none** — `noPrivilegedFields()` blocks the field |

**Global:**

| Path | Client read | Client write |
|---|---|---|
| `users/{uid}` | self, platform admin | self, presentation fields only (`noPrivilegedFields()`) |
| `permissions/{permissionId}` | signed-in | **none** — global catalog |
| `platformAdmins/{uid}` | allowlisted admin claim | **none** |

**Coverage note (as of this rev — `firestore.rules` is 516 lines):** the two blocks that Rev 1.1 listed as
missing (`policy`, `invitations`) have since landed, as have `teams`, `integration_states`,
`integration_deliveries`, `deletion_tombstones`, `digest_markers`, `sso_states`, `sso_configs`,
`platform_incidents` and `platform_config`. **`legal_holds`, `rate_limits` and `abuse_flags` have no
`match` block** — they fall through to the global deny, which is the correct behaviour for a server-only
collection: a client read fails with `PERMISSION_DENIED` and the Admin SDK is unaffected. `usageCounters`
needs no block at all: it is a field, and the field allowlist on the org/user document already denies
client writes. A missing block is safe (deny) but the corresponding client feature fails with
`PERMISSION_DENIED` instead of a clear error, which is why the rules suite — not QA — is expected to
catch it.

**Known narrowing defect (open):** the `organizations` update allowlist includes `domainClaims` and does
not validate its shape. Any org admin can therefore assert `verified: true` for any domain, which SSO
then trusts. This is a rules defect, recorded with its attack path in `docs/SSO.md` §9.1 and
`docs/SECURITY.md` §3 (T17); the planned fix is server-written claims only (`docs/SSO.md` §9.2).

Required rules tests: cross-tenant read and write on every top-level collection, unauthenticated
read, suspended member, `orgId` mutation on update, field smuggling on create/update, client write to
each authoritative collection, and storage path traversal (`RULES-XT-01..08`, `RULES-FIELD-01`,
`RULES-STORAGE-01..06` in `TESTING.md` §6).

---

## 7. Retention and deletion

| Class | Collections | Default retention | Deletion path |
|---|---|---|---|
| Identity | `users` | until account deletion + 30 d | soft (`status=pendingDeletion`) → hard delete by scheduled job → audit references anonymized to `uid:<hash>` |
| Tenant config | `organizations`, `memberships`, `roles`, `invitations`, `policy` | life of the org | org deletion: soft → 30 d → hard delete |
| Content | `conversations`, `messages`, `documents`, `collections`, `knowledge_chunks`, `knowledge_indexes`, `tasks` | `organizations.retentionDays` (7–365, default 90) | TTL sweep on `deletedAt`, then object deletion in Storage |
| Execution trail | `inference_executions`, `agent_runs`, `workflow_runs`, `usage_events` | 400 d (billing reconciliation needs a full year) | scheduled sweep; aggregated rows survive |
| Billing | `subscriptions`, `invoices`, `payment_intents`, `payment_transactions`, `entitlements` (all top-level, all carrying `orgId`) | 7 years (financial record) | never hard-deleted while the org exists; org deletion retains anonymized financial records |
| Audit | `audit_events` | 13 months (enterprise: configurable to 36) | retention job writes a tombstone event, then deletes the range |
| Notifications | `notifications`, `digest_markers` | 90 d | TTL on `createdAt`; markers are per user-day and expire on the same schedule |
| Rate limiting | `rate_limits` | hours | refill state is disposable; a deleted bucket simply refills to capacity |
| Abuse review | `abuse_flags` | 90 d | TTL; flags are advisory and carry no enforcement |
| SSO flow state | `sso_states` | 10 min | expired states are inert (`consume` rejects them); a sweep may delete `expiresAtMs < now` |
| Voice | `voice_consents` | until revoked or the policy version changes | server-written; revoked record keeps `granted: false` and `grantedAtMs: null` |
| Platform operations | `platform_incidents`, `platform_config` | life of the platform / 13 months for incidents | never deleted by tenant deletion |
| Deletion proof | `deletion_tombstones` | indefinite | contains only hashes and counts |

Rules:

- Deletion is **always** `deletedAt` first, then a scheduled hard delete. No user action deletes a
  document synchronously except an explicit "delete message" which also writes an audit event.
- A hard delete of a document that is referenced by `knowledge_chunks` must retire the chunks first;
  orphaned chunks are detectable (`documentId` with no document) and are swept nightly.
- Backups expire on the schedule in `OPERATIONS.md` §4; a deleted tenant's backup copy is not
  restorable without a documented, audited procedure.
- Export (`documents.kind="export"`) bundles are deleted by TTL, not manually, so an expired export
  link cannot be resurrected.
