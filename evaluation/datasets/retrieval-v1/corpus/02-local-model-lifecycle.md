# Local model lifecycle

The on-device model is a file on the user's machine, not a service. AURELITH
treats it as a resource with an explicit lifecycle, because every failure mode
of a local model looks like a broken product if it is not named.

## States

A local model is `absent`, `downloading`, `verifying`, `ready`, or `evicted`.
`absent` is the default on a fresh browser profile. `downloading` reports real
bytes received, never a timer-driven percentage. `verifying` compares a checksum
against the manifest and discards the artifact on mismatch. `ready` is the only
state in which the router may select local execution. `evicted` means the
browser reclaimed storage or the user removed it.

## Installation is explicit

Nothing downloads a multi-gigabyte model without a user action. The install
action names the model, its size, and its quantisation on the button. When the
download fails partway, the partial artifact is deleted rather than resumed,
because a partially verified blob is a security problem, not a convenience
problem.

## Readiness is client-authoritative

The server cannot observe a device. Therefore `local` readiness is reported by
the client and trusted only as a routing hint. It is never used to authorize
anything: a client that lies about readiness gets a failed generation, not
elevated access.

## Warm start and eviction

A ready model is warmed on first use. Cold start is visible in the UI as
`LOCAL_MODEL_NOT_READY` with an install or warm action, never as a spinner with
no explanation. Eviction is handled by re-probing on failure: if a generation
throws because the model vanished, the capability profile is invalidated and the
router falls back or refuses with the reason attached.

## What the user is told

The state is always visible where the domain is chosen. A user who selected
local-only and has no model sees why they cannot send a message, with the exact
model name and size required. Honest unavailability is better than a silently
degraded answer, because the user chose local for a reason that the product
cannot verify.

## Storage budget

A quantised model is hundreds of megabytes to several gigabytes. The product asks
the browser for a persistent storage grant before downloading and treats a denied
grant as a first-class outcome: the user is told the model cannot be kept, not
that installation failed. A model that silently disappears between sessions is a
bug report that takes three rounds to diagnose.
