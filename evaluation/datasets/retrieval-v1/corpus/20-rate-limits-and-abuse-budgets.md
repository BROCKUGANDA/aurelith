# Rate limits and abuse budgets

Every limit exists twice: as a cost control and as an abuse control. A request
that is free to the platform is still worth limiting if it can be used to
enumerate data or to burn a shared resource.

## The surfaces

Authentication attempts are limited per address and per account, with
exponential lockout. Inference is limited per user and per organization, with a
separate monthly quota. Uploads are limited per hour and per day. Agent runs are
limited by concurrency and by a per-minute count. Webhooks are limited per
provider with a burst allowance, because providers retry aggressively and a hard
limit turns a provider incident into a delivery outage.

## Limits are not quotas

A rate limit bounds the rate. A quota bounds the total. Conflating them produces
two failure modes: a system that refuses a legitimate retry because the burst
was consumed, or a system that lets one tenant consume the month in a morning
because nothing counted the total.

## Cost is a security concern

An unbounded inference path is also a billing risk. Quotas are enforced before
the provider call, not after, so a runaway client cannot spend money the
organization has not authorized. The check happens inside the reservation
transaction, which is why two parallel requests cannot both pass a nearly
exhausted budget.

## What happens when a limit is hit

A rate limit returns a retry-after, not a generic error, and the client renders a
countdown rather than a red banner. A quota exhaustion returns the reset date and
the upgrade path. Both are normal states of a healthy system, and treating them
as crashes is how products teach users to distrust error messages.

## Distributed counters overshoot

Counters are not perfectly atomic across regions, so a limit can be exceeded by a
small margin under contention. That is accepted. A small overshoot is cheaper
than a hard fail that rejects a legitimate request at the boundary, and the
quota, not the rate limit, is the control that protects money.

## Per-tenant fairness

A shared pool lets one tenant starve the rest during a spike. Limits therefore
have a tenant dimension as well as a global one, and the tenant limit is the
tighter of the two. When a tenant is throttled the response names the tenant
budget rather than the platform budget, so the operator knows which knob to turn
and does not open a platform incident for a single noisy customer.
