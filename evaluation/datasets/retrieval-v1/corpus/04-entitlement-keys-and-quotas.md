# Entitlement keys and quotas

An entitlement answers one question: may this scope use this capability? A quota
answers a second: how much of it is left? AURELITH deliberately stores both on
one document, because splitting them produced a class of bug where a customer
could call an API they had no budget for.

## The sixteen canonical keys

The grantable set is closed and defined in code. It covers intelligence
(`intelligence.local`, `intelligence.cloud`, `intelligence.multimodal`),
knowledge (`knowledge.storage`, `knowledge.semantic_search`,
`documents.advanced`), agents (`agents.create`, `agents.execute`), workflows
(`workflows.create`, `workflows.execute`), integrations
(`integrations.connect`), analytics (`analytics.advanced`), organization
(`organization.members`, `organization.audit`), and enterprise (`enterprise.sso`,
`payments.crypto`). A plan may grant only these keys. An unknown key is rejected
at write time rather than silently ignored.

## The retired inference namespace

Earlier drafts granted a separate `inference.tokens.monthly` key to carry a token
allowance. That was retired. Two keys for one capability make an alias that can
never be deleted, because removing one revokes live grants. The allowance now
rides on the capability key itself as `quota: { key, units }`, and `quota.key`
must equal the feature key. A regression test asserts that no plan emits an
`inference.*` key.

## Scopes

An entitlement is either org-scoped or user-scoped. Org scope requires `orgId`
and forbids `uid`; user scope requires `uid` and forbids nothing else. A
document that violates this is rejected, because a user-scoped grant without a
uid is a dead grant and an org-scoped grant with a uid is a leak.

## Evaluation

The check path is `checkEntitlement`, which reads the records for the scope and
folds them: status must be active, expiry must be in the future, and for a
metered key the remaining quota must cover the requested units. The result is a
decision plus the reason, never a bare boolean, so the UI can explain a refusal
instead of showing a lock icon.

## What quotas do not do

A quota does not throttle concurrency. It caps cumulative usage per period. Rate
limiting is a separate control with its own budget, and confusing the two
produces systems that either let a burst through or refuse a legitimate retry.

## Reading an entitlement in the UI

The client renders capability from the entitlement check, not from the plan name.
A plan can be renamed, repriced, or superseded, but the keys it grants are the
stable surface. That is why the pricing page maps plans to keys explicitly, and
why a support agent can answer "do I have workflows" from the check response
rather than from a screenshot of a receipt.
