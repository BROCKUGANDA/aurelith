# Audit hash chain

The audit log answers "what happened" and, more importantly, "has anything been
changed since". It is append-only and hash-chained per tenant per day.

## The chain

Each event stores a canonical JSON snapshot, the previous event's hash in the same
`(orgId, dayBucket)` scope, and its own hash computed over the snapshot plus the
previous hash. Canonicalisation matters: keys are sorted recursively, dates are
normalised, and undefined values are dropped, so two identical events serialised
by different code paths produce the same hash.

## Verification

A verifier walks a scope in sequence order and recomputes each hash. A mismatch
means either the event body changed or the ordering changed, and both are
incidents. The check runs nightly and on demand, and a break emits an alert rather
than a log line, because a broken chain is not a warning.

## Values that cannot be hashed

A snapshot containing a function, a circular reference, or a float with an
ambiguous representation is rejected. Hashing something that cannot be
reproduced produces a chain that fails verification for no reason, which trains
people to ignore the verifier.

## What is recorded

Membership changes, role changes, policy changes, payment settlement, approval
decisions, run starts, cancellations, exports, and administrative actions. Each
event carries the actor, the target path, a before and after snapshot where
meaningful, a trace id, and a truncated or hashed source address.

## Redaction

A snapshot is not a dump. Fields are allowlisted, and values that could carry
secrets — tokens, keys, free text that may contain personal data — are excluded
before hashing. An audit log that stores secrets is a liability with a nice
name.

## Retention and the tombstone

When retention deletes a range, a tombstone event records the deletion inside the
same chain. Without it, the next event's previous hash would point at nothing and
the chain would look tampered with.

## Reading the chain

A reviewer reads a scope in sequence order, not by timestamp. Two events can share
a millisecond, and ordering by time would make verification fail for a reason
that has nothing to do with tampering. The sequence number is the ordering key,
and the timestamp is evidence, not an index.
