# Payment intent lifecycle

An intent is the bridge between a click and a confirmed transfer. It freezes
everything that decides settlement at creation time, so verification is a
comparison rather than a negotiation.

## Creation

`createPaymentIntent` requires an org admin, resolves the plan from the
server-side catalog, and asserts the quote the client echoed. The client may
repeat a price; it may never set one. The intent records the amount in minor
units, the currency, the chain, and for crypto the token address, decimals,
recipient, and — on Solana — the cluster genesis hash. Those values are read
from the chain registry, not from the request body.

## Expiry

An intent expires one hour after creation. Settlement checks expiry inside the
transaction and refuses with `PAYMENT_FAILED` and reason `intent_expired`. The
window exists so that an old signature cannot be replayed against a price that
has since changed.

## Statuses

There are four: `PENDING`, `SETTLED`, `FAILED`, `EXPIRED`. `SETTLED` is terminal
and can only be written by the settlement transaction. A client that calls verify
twice gets the first settlement back rather than a second grant.

## Refusing work the server cannot finish

When no fiat provider adapter is configured, the intent endpoint refuses to
create a fiat intent at all, returning `INTEGRATION_UNAVAILABLE` with reason
`fiat_provider_not_configured`. Accepting money the system cannot confirm is
worse than a clear refusal, because the failure surfaces days later as a support
ticket with a payment the platform cannot see.

## Verification is observation plus judgement

Chain verification is split in two: an adapter reads the chain and returns what
it saw, and a validator compares that observation to the intent under a policy.
The adapter never decides. This is what makes the judgement testable without a
network, and it is why a misconfigured RPC produces a network-mismatch error
with both chain ids rather than a wrong settlement.

## Why the client echoes the price

The echo exists to catch a stale UI, not to let the client set a price. A tab left
open across a price change would otherwise charge the old amount silently. When
the echoed amount disagrees with the catalog the intent is refused with a quote
mismatch, and the client refreshes the plan card. The refusal is cheap; a
mis-charged customer is not.
