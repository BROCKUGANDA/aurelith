# Error taxonomy and recovery

Every user-visible failure maps to exactly one code. The code is the contract;
the HTTP status is a coarse hint and the message is versioned copy that can change
without breaking anything.

## What a code carries

A stable identifier, a retryable flag, a short user message, a concrete recovery
action, and a set of telemetry fields. The message never contains a stack trace,
an internal hostname, a provider payload, or personal data. The trace id is
always present and always copyable, because the first thing support needs is the
ability to find the exact request.

## Retryable means safe

A code marked retryable means an automatic retry will not lose the user's work
and will not double-charge. That is a stronger claim than "might work later".
Rate limits are retryable with a countdown. Quota exhaustion is not retryable
until the period resets. A payment verification failure is never retryable,
because retrying a forged event is how a loop becomes an outage.

## The fallback code is a smell

`INTERNAL_ERROR` is a last resort. A failure that reaches it is a taxonomy defect
as much as a bug: either a case was not classified or an exception escaped its
boundary. The rate of `INTERNAL_ERROR` is therefore a product-quality metric,
not just an operations one.

## Recovery is a next step

"Try again later" is not a recovery action. A recovery action names what the user
can do now: install the on-device model, wait for the countdown, sign in again,
ask an administrator for the missing role, or copy the trace id and contact
support. A code with no recovery action is a dead end and should not ship.

## Loading states obey the same rule

A progress percentage is shown only when the denominator is real: bytes sent,
chunks processed out of a known total, confirmations out of a required
threshold. A percentage driven by a timer is a lie that eventually gets noticed,
and when it does, every other number in the product becomes suspect.

## Copy stability

Error copy is versioned separately from the code. A wording change does not
change the identifier, so dashboards and runbooks keep working while the sentence
the user reads improves. The identifier is the contract; the sentence is
presentation, and mixing the two makes every copy edit a breaking change.
