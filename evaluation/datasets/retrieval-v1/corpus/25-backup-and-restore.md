# Backup and restore

A backup that has never been restored is a hypothesis. The procedures below exist
because the failure mode of an unverified backup is discovered at the worst
possible moment.

## Schedule

Firestore takes a daily managed backup with fourteen-day retention, plus a weekly
export to a bucket in another region with ninety-day retention. Storage buckets
keep object versions for thirty days. Secrets keep versions with a destruction
delay, so an accidental delete is recoverable for a month.

## Restore verification

Weekly, the most recent daily backup is restored into a scratch database. A
verification script asserts that per-collection counts are within one percent of
the backup manifest, that each audit chain scope verifies, that usage sums match
the exported counter snapshot, and that a sample of documents deserialises
against the current schemas. Byte-presence is not enough: a backup that restores
bytes the current code cannot read is not a backup.

## Duration is measured

The restore's wall-clock duration is recorded. If it exceeds the stated recovery
time objective, the objective is wrong and must be corrected rather than quietly
missed. An RTO nobody has measured is a marketing number.

## Failure definition

A restore that requires manual schema surgery is a failed restore, even if the
data eventually comes back. It produces a runbook addition and a bug, because the
next restore will happen under more pressure.

## What backups do not cover

A backup cannot distinguish deletion from corruption after the retention window.
A tenant that deleted data ninety-one days ago cannot have it restored, which is
why account deletion has a thirty-day cancel window and a tombstone record.

## Restore is a rehearsal

The team runs a restore into staging once per release cycle, even when nothing
changed, so that the procedure stays executable by whoever is on call that night
rather than by the one person who wrote it.

## What is never restored

Audit events are restored but never re-hashed: the chain is verified after
restore and a mismatch is reported rather than repaired. Recomputing hashes to
make a restore look clean would destroy the only evidence that something went
wrong, which is precisely the evidence an incident needs.
