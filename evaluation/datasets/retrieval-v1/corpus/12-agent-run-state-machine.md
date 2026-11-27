# Agent run state machine

An agent run has fifteen internal phases and one persisted status. The phases are
the state machine; the status is a projection for dashboards and rules.

## The fifteen phases

`CREATED`, `VALIDATING`, `CLASSIFYING`, `POLICY_CHECK`, `PLANNING`,
`AWAITING_APPROVAL`, `EXECUTING`, `VERIFYING`, `COMPLETED`, `FAILED`,
`CANCELLED`, `REJECTED`, `TIMED_OUT`, `PAUSED`, `REQUIRES_REAUTH`. Five of them
are terminal: `COMPLETED`, `FAILED`, `CANCELLED`, `REJECTED`, `TIMED_OUT`.

## The edges are explicit

The transition table is a literal map, and anything absent from it is illegal.
`assertTransition` refuses a terminal state as a source, refuses an edge that
does not exist, and refuses an edge whose guard does not hold. Three edges are
guarded: resuming from `AWAITING_APPROVAL` requires `approvalGranted`, reaching
`COMPLETED` requires `verifierPassed`, and leaving `REQUIRES_REAUTH` requires
`reauthCompleted`.

## Guards fail closed

A guard reads a context field and requires it to be exactly true. An absent
signal is a no. This is why a timer cannot resume a paused run: only an explicit
approval decision supplies the guard's input.

## The persisted projection

Six statuses: `queued`, `running`, `paused`, `completed`, `failed`, `cancelled`.
The mapping is lossy in three places — rejection and timeout both land on
`failed`, and re-authentication lands on `paused` — and that is acceptable only
because the phase is stored on the same document. A writer that sets status
without phase is a defect.

## Why fifteen phases for a product with no model

`CLASSIFYING` and `PLANNING` are structural: today the plan is data supplied by
the caller, so both phases pass through deterministically. They exist so that a
future planner plugs into a contract that already has the right phases, and so
that audit records describe intent rather than implementation.

## What the terminal state means

Terminal means no further writes are accepted, not that the work succeeded. A
run that ended in `REJECTED` is terminal and its status is `failed`; the phase is
the only place the distinction survives.

## Resuming a paused run

A paused run is resumed by reading the persisted plan from the run document, not
from the caller. That is what makes resume safe: the client cannot substitute a
different plan for the remainder of the work. The resume path also re-authorizes
each remaining step, because a role removed while the run waited must take effect
before the next tool call rather than after the next deployment.
