# Security rules: deny by default

The rules file starts with a global deny and then adds explicit allows. A
collection without a block is inaccessible, which is the correct failure mode:
a newly added collection is closed until someone writes a rule and a test for it.

## Structural properties every block must have

Signed-in and a verified email. A membership lookup against the document's org.
An immutable orgId on update. A field allowlist on create and update, so a client
cannot smuggle `status`, `plan`, `costMinor`, `roleIds`, or an audit field. And
an ownership check wherever the document has a creator.

## Authoritative collections deny all client writes

Payment intents, transactions, subscriptions, invoices, entitlements, usage
events, inference executions, audit events, agent runs, workflow runs, chunk and
index documents: every one of these is written only by a Cloud Function. The
Admin SDK bypasses rules, so denying client writes costs nothing and closes the
only path an attacker would have.

## Roles are read from memberships

The rules read `memberships.roleIds` and evaluate a set membership, not a scalar
rank:

    function hasAnyRole(orgId, keys) {
      return isMember(orgId) && membership(orgId).roleIds.hasAny(keys);
    }

A membership with an empty role list is invalid and fails closed. A legacy
scalar role field is ignored rather than honoured, because honouring it would
grant access through a field nobody maintains.

## Field allowlists beat blacklists

A blacklist of privileged fields is a race against every future field. An
allowlist states exactly which fields a client may write on this document, and
a new field is denied until it is added deliberately.

## The tests are the guard

Rules that have never been executed are a hypothesis. The suite asserts
cross-tenant denial, unauthenticated denial, suspended-member denial, orgId
mutation, field smuggling, and every authoritative collection's write denial.
A rules change without a test change is a review blocker.

## Testing the negative

Most rule bugs are permissive, not restrictive: a block that allows too much
passes every manual test because the happy path works. The suite therefore leads
with denials — unauthenticated read, cross-tenant read, suspended member, update
that mutates orgId, create with a smuggled privileged field — and treats a
missing denial test as an untested collection rather than an untested edge case.
