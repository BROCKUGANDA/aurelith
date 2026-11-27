# Offline capture and sync

The product is offline-first for capture and online-authoritative for business
state. That split is the whole design: a user can write while disconnected, and
nothing that costs money or grants access is decided on the device.

## Capture

The composer accepts input offline. A submitted message is written to a local
queue with a client-generated id, rendered optimistically as pending, and flushed
when connectivity returns. A reload preserves the queue, because losing a draft
on refresh is indistinguishable from losing data.

## Idempotency

Each queued entry carries a client message id. The server treats that id as an
idempotency key: a retry after a timeout either creates the message or returns
the one that exists. Without it, a flaky connection produces duplicate messages,
which is a visible correctness bug in a chat surface.

## Conflicts

When a queued write conflicts with a server version, the result is
`SYNC_CONFLICT` with both versions, and the user chooses. Last-write-wins is not
acceptable for documents a person typed, because the loser's work disappears
without a trace.

## What is never local

Entitlements, subscription state, payment intents, and audit records are never
read from the local cache to make a decision. They may be cached for display with
a stale marker, and a write always re-checks server-side. A device that has been
offline for a week must not resume with a week-old idea of the plan.

## Failure is visible

A failed flush is not silent. Failed entries stay in the queue with a per-item
retry and an escape hatch to copy the text out. A queue that silently drops
entries is worse than no queue, because the user believes their work is saved.

## Ordering

Queued entries are flushed in creation order per conversation. Global ordering is
not promised, because two devices can be offline simultaneously and any global
order would be a fiction. Per-conversation order is what a reader perceives, so
that is what is guaranteed.

## Storage limits

The local queue is capped. When it fills, the newest entry is refused with a
visible message instead of silently evicting the oldest, because the oldest entry
is the one the user typed first and is most likely to be the one they care about.
A queue that quietly discards is a data loss incident with a delayed report.
