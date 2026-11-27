# Quota reservation and settlement

Metered inference is bracketed by two calls: begin, which reserves tokens, and
complete, which commits or releases them. The reservation exists because a
generation can fail after the provider has already billed for the input.

## Why reserve at all

Without a hold, ten concurrent requests each read the same remaining budget,
each decide they fit, and the organization overspends by an order of magnitude.
The hold makes the gate a single-document read-modify-write inside a
transaction, so the second request sees the first request's reservation.

## Where the reservation lives

Holds are stored in the same period counter as committed usage, namespaced with a
`reserved.` prefix:

    usageCounters["2026-11"]["inference.tokens"]          = committed
    usageCounters["2026-11"]["reserved.inference.tokens"] = held

Storing them together means the quota gate is one document read producing one
consistent snapshot. A separate reservations collection would need a second read
and a second reconciliation path.

## The arithmetic

The invariant is `available = limit − committed − reserved`, computed in the
same transaction as the reservation. A request larger than `available` is
refused with `INFERENCE_QUOTA_EXCEEDED`; there is no partial grant and no
rounding down, because a silently clamped request produces a wrong answer that
looks successful.

## Settlement

On success, `completeInferenceExecution` commits the actual tokens and releases
the hold. On failure or cancellation it releases the hold and bills nothing. The
release can never exceed what was held, so a double release is harmless. When
actual usage exceeds the hold, the excess is still committed and the execution
is flagged `overReserved`, which is an alerting signal that the estimate was too
low — not an error, because refusing the overage would lose revenue and
under-report usage.

## Both keys are flat

Metric names contain dots. Writing `usageCounters.2026-11.inference.tokens` as a
string path creates a nested map with the metric split in half, and the reader
then returns zero — a silent quota bypass. Both writes therefore use explicit
`FieldPath` segments, which are taken literally.

## Stale holds

A crashed execution would hold budget forever, so a scheduled sweep finds
executions that are still running past their mode timeout (local five minutes,
cloud ten, hybrid fifteen) and moves them to `TIMED_OUT` through the same path
as completion, releasing the reservation. A stale hold is a budget outage, which
is why the sweep is scheduled rather than on demand.

## Estimating before you know

The caller may supply an estimate, and the server uses a conservative default per
mode when it does not. The default is chosen high enough that a typical run does
not over-reserve the meter and low enough that a burst of unestimated requests
cannot claim an entire monthly allowance. The estimate is never billed; it only
sizes the hold. Billing always uses observed usage, because the estimate is a
planning number and the invoice is a factual one.
