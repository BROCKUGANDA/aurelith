# Workflow idempotency

A workflow retries. A webhook is delivered twice. A user presses the button again.
Every one of those is normal, and every one of them must not double-charge,
double-send, or double-create.

## Node idempotency classes

Each node declares whether it is pure, idempotent, or effectful. A pure node has
no side effects and can be retried freely. An idempotent node has a side effect
but converges when repeated with the same input. An effectful node changes the
world in a way that cannot be undone by repeating it, so it requires an
idempotency key before it is allowed to run.

## Run-level keys

A run carries an idempotency key that is unique per workflow for thirty days. A
duplicate trigger returns the original run id instead of starting a second run.
For inbound webhooks the key is derived from the provider event id, so a
provider retry storm produces one run and a log line, not a hundred runs.

## Step-level keys

Inside a run, an effectful step derives its key from the run key, the node id, and
the attempt number. The key is passed to the external system, which is the only
place that can enforce it correctly. A platform that retries an external call
without giving the external system a key is hoping, not engineering.

## Resume, not restart

When a node fails permanently, the run can be resumed from that node. Completed
upstream nodes are not re-executed, which is what makes resume safe: the
expensive or destructive steps already happened exactly once.

## What is not enforced

There is no exactly-once delivery guarantee, and claiming one would be dishonest.
The guarantee is exactly-once effect for nodes that declare an idempotency key and
whose target honours it. Everything else is at-least-once with deduplication at
the boundary, which is the strongest claim an HTTP-based system can make.

## Dry run

A dry run executes the graph with effectful nodes replaced by mocks and reports
the artifacts it would have produced. It is the cheapest way to catch a wiring
mistake before a real send, and it is explicitly not a guarantee: a dry run that
passes says the graph is shaped correctly, not that the external system will
accept the call.
