# Retention and deletion

Retention is a product promise and a legal exposure at the same time. The policy
is per class of data, because "delete everything after ninety days" would erase
the audit trail that proves what happened.

## Classes

Identity records live until account deletion plus a thirty-day window. Tenant
configuration lives for the life of the organization. Content follows the
organization's retention setting, between seven and three hundred and sixty-five
days. Execution trails — inference, runs, usage events — are kept for four
hundred days so that a full billing year can be reconciled. Billing records live
for seven years. Audit records live for thirteen months by default, configurable
to thirty-six for enterprise.

## Soft delete first

Deletion writes a `deletedAt` marker, then a scheduled job hard-deletes. No user
action removes a document synchronously, except an explicit message deletion,
which also writes an audit event. The delay exists so that an accidental delete
is recoverable without a backup restore.

## Deletion order

A document that is referenced by chunks must have its chunks retired first;
otherwise the index returns citations to a document that no longer exists. The
sweeper detects orphaned chunks nightly and removes them. A chunk with no
document is a retrieval defect that also happens to be a privacy defect.

## Audit outlives its subject

When retention deletes a range of audit events, it writes a tombstone event
recording the deletion itself. The hash chain remains verifiable across the gap,
which is the only way to prove that nothing was quietly removed.

## Account deletion

A deletion request starts a thirty-day window with a cancel option. After the
window, personal data is hard-deleted, audit references are anonymised to a
stable hash, and content shared with an organization is retained under the
organization's policy with the attribution anonymised. The receipt is a
verifiable record, not an email that says "done".

## Legal hold

An organization can pin a date range against deletion while a dispute is open.
The hold is recorded as an audit event and the sweep skips matching documents
rather than deleting them and apologising later. A hold that is not auditable is
indistinguishable from a bug that stopped deletion, so both are surfaced on the
same dashboard.
