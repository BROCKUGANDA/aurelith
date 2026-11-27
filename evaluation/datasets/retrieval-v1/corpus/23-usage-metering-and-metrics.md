# Usage metering and metrics

Metering is the accounting layer. It is server-authoritative by default, because
the client is the one party with an incentive to under-report.

## Two authorities

A metric is either server-recorded or client-recorded with a cap. Server-recorded
metrics cover anything the platform observes directly: inference tokens, agent
runs, agent steps, workflow runs, storage bytes, knowledge chunks. Client-recorded
metrics cover what only the device can know: local inference tokens and runs,
document uploads, document bytes, sync operations. Every client metric has a
per-period cap, which bounds the damage from a lying or buggy client.

## The ledger

Usage events are append-only. Each carries a scope, a metric, a quantity, a
period, a source reference, and a dedupe key. The dedupe key makes at-least-once
delivery exactly-once for accounting: a retried event with the same key is
ignored rather than counted twice. Counters are a derived projection, and a
reconciliation job reports drift instead of silently correcting it.

## Cost basis is frozen

An execution records the cost basis it was billed at. Reports aggregate that
number; they never recompute from a price table, because a price change would
retroactively alter historical revenue. Frozen facts are the difference between
an audit and a guess.

## Attribution

Every metered action names its scope and, where relevant, its project, actor, and
authorising entity. Without attribution, a cost spike is unexplainable: the
organization sees a number and cannot tell whether it was one agent loop, one
import, or one abusive account.

## Threshold notifications

An organization is notified at eighty percent and at one hundred percent of its
period allowance. The notification names the metric, the limit, the usage, and
the reset date. A limit that arrives as a surprise at the moment of exhaustion is
a product failure even when the accounting is correct.

## Reconciliation

Nightly, the projection is recomputed from the event log and compared to the
stored counters. A difference is recorded as drift rather than overwritten,
because a counter that silently corrects itself hides the bug that produced the
difference. Two consecutive runs with non-zero drift are an incident, not a
rounding curiosity.
