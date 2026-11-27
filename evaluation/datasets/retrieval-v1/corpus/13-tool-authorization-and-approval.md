# Tool authorization and approval

A tool is invocable only because it is registered. Registration is the security
boundary: an unregistered tool id cannot be called, so neither a caller nor a
model can invent a capability.

## What a registration declares

A tool declares its input and output schemas, the entitlements and roles
required, its timeout, its retry policy, its idempotency policy, whether it
requires approval, and its audit policy. The registry validates all of this at
module load and throws on a duplicate id, a timeout above thirty seconds, more
than two attempts, or a missing permission list. A tool with no declared
permissions is rejected rather than assumed public.

## Authorization happens twice

Before the plan runs, every step is authorized. A plan containing a step the
caller cannot run is rejected before any tool executes, which prevents the
half-run state where the first two steps succeeded and the third was denied.
Immediately before each execution, the step is authorized again, because
entitlements can expire and roles can be revoked between steps.

## Denials are recorded

A denied step is appended to the run with status `denied` and an error code that
names what failed: unregistered tool, invalid input, missing entitlement, or
missing role. The run then halts or continues according to the tool's onDenied
policy. A denial is never a silent skip, because a silent skip looks like a
successful run that produced less work.

## Approval gates

A tool that exposes other people's data is approval-gated. The gate is per step,
single-use, and admin-only. An approval carries an expiry of fifteen minutes; an
expired approval moves the run to a timeout phase rather than hanging. A plain
member cannot approve their own gated step, which is the difference between a
control and a formality.

## Output is validated, never repaired

A tool's return value is parsed against its declared output schema. A mismatch
fails the step and the run. There is no repair path, because a repair path is how
a malformed payload becomes a trusted one.

## Timeouts are part of the contract

A tool's timeout is declared at registration and capped by the platform. When it
expires the step fails with a timeout code rather than hanging the run, and the
run records which tool was slow. A tool without a declared timeout is rejected at
registration, because an unbounded call is an unbounded incident.
