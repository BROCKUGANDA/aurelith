# Firestore tenant isolation

Tenant isolation is the highest-impact control in the product. It is enforced
three times, in three different places, because any single mechanism can be
bypassed by one bug.

## Every org-owned document carries orgId

The path already implies the tenant for org subcollections, but the field is
required anyway. Collection-group queries cannot filter on a path segment, and
security rules cannot compare a path segment to a document field without a
lookup. A stored orgId makes both possible, and it makes cross-tenant reporting a
single query instead of one query per tenant.

## Membership is verified server-side

For every read and write, the server resolves the caller's membership document
and returns the roles, permissions, and status. A missing, suspended, or removed
membership fails closed. The client never supplies the tenant as authority: an
orgId in a URL or body is a claim to be checked, not a fact to be trusted.

## The rule predicate is field-based

Because top-level collections do not encode the tenant in their path, the rules
read the field:

    function canReadOrgDoc(orgId) {
      return isPlatformAdmin() || (orgId is string && isMember(orgId));
    }

`isMember` performs a `get()` on the membership path and requires status
`active`. This is the single most important consequence of the flat layout, and
the most common way a rules regression sneaks in.

## orgId is immutable

An update that changes orgId is rejected. Moving a document between tenants is
not an operation; it is a copy plus a delete, both audited. Without this rule, a
contributor in one tenant could hand a document to another tenant and keep read
access through their own membership.

## Failures look alike on purpose

A request for another tenant's document and a request for a document that does
not exist both return the same denial. Distinguishing them would let an attacker
enumerate ids across tenants, which is a data leak even when no content is
returned.

## Collection-group queries

A message search across projects is a collection-group query, which ignores the
parent path. Filtering on a stored orgId is the only way to keep it inside a
tenant, and the index that serves it is scoped to the same field. A
collection-group query without a tenant filter is not slow, it is wrong, and the
rules cannot see it — which is why the application layer applies the filter and
the tests assert the denial.
