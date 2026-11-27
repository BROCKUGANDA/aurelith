# Fiat webhook verification

The fiat webhook is the only public HTTPS endpoint in the system. Everything
about it follows from that: it authenticates with a signature rather than a
token, and it processes nothing before verification.

## Raw body, always

The signature covers the exact bytes the provider sent. Parsing the JSON first
and re-serialising it changes key order and whitespace, which breaks the
signature for legitimate events and — worse — creates a class of bug where a
lenient parse accepts a body that the signature did not cover. The handler
therefore reads the raw body once and verifies before parsing.

## The scheme

The reference adapter reads a header of the form `t=<unix seconds>,v1=<hex hmac>`.
It computes HMAC-SHA256 over the string `"<t>.<rawBody>"` using the shared
secret, and compares each candidate `v1` value with a constant-time comparison.
Multiple `v1` values are accepted so that a secret rotation can overlap without
dropping events.

## The replay window

A timestamp older than five minutes in either direction is rejected with
`signature_timestamp_out_of_tolerance`. The window bounds replay: an attacker
who captures a valid body cannot use it a day later, and clock skew between the
provider and the platform is tolerated up to the window.

## Status codes carry meaning

A verification failure returns 401 and processes nothing, so a forged event
cannot cause a retry storm. A business rejection — an amount that does not match
the intent — returns 200, because retrying it will never succeed and a retry
storm is a self-inflicted outage. A transient internal failure returns 5xx so the
provider does retry.

## Events

Three event types are supported: `payment.succeeded`, `payment.failed`, and
`payment.refunded`. Succeeded triggers settlement, which is idempotent on the
provider event id. Failed marks the intent failed. Refunded records a refund row
and an audit entry with action `manual_review` — it does not revoke entitlements,
because clawing back access automatically on a refund is a business policy that
must be decided by a human.

## Only the reference adapter exists

The adapter registry contains exactly one entry, `hmac`. No Stripe or Coinbase
Commerce implementation is present. Provisioning a real provider means
implementing that adapter, not changing the webhook contract.

## Delivery is at least once

Providers retry. The handler is built for at-least-once delivery, not for a single
clean call: settlement is idempotent on the provider event id, and the ledger
document id is derived from it. A redelivered success therefore returns the
original settlement, and a redelivered failure updates an intent that is already
failed without changing anything. The only thing a retry can add is a log line.
