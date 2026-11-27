# Cloud inference and App Check

Cloud execution goes from the browser to the model provider through Firebase AI
Logic. It does not pass through a Cloud Function. That shape has one security
consequence that dominates the design: the browser is the client, so the browser
must be attested.

## App Check on every request

Every browser-originated call carries an App Check token obtained from
reCAPTCHA Enterprise. The token is verified server-side. A missing or invalid
token fails with `APP_CHECK_FAILED` before any work is done. This is not
optional hardening: without it, a stolen ID token is enough to spend an
organization's inference budget from a script.

## No API key in the bundle

The provider key never appears in client assets. AI Logic proxies the request,
so the deployable bundle contains a Firebase web configuration (public by
design) and nothing that can be exchanged for unlimited provider access. A
build-time check scans for provider key shapes in the emitted assets, and a key
found there is treated as a release blocker rather than a warning.

## What the execution record captures

Before the first token, the server writes an `inference_executions` document with
status `RUNNING`, the resolved domain, the model id, the provider, the
entitlement key that gated the run, and the reservation it took. On completion
it records token usage, latency, cost basis, and — if the run was billed — the
usage event id. The record is the only place a cost figure may be trusted.

## Failure mapping

A provider 5xx becomes `CLOUD_MODEL_UNAVAILABLE` with a bounded retry and a
visible fallback. A timeout becomes `INFERENCE_TIMEOUT` with the partial output
retained and marked truncated. A safety block becomes `INFERENCE_INVALID_OUTPUT`
rather than an empty success. Provider internals never reach the user: the wire
message is generic and the detail lives in the structured log, keyed by trace id.

## Budget

Cloud execution is the expensive path, so it is metered before it starts. The
quota gate runs inside the same transaction that reserves the tokens, which is
why an organization cannot exceed its monthly allowance by issuing requests in
parallel. Requests larger than the remaining budget are refused outright instead
of being clamped to what fits.

## Why the server does not proxy inference

Proxying every token through a Cloud Function would double the latency and pay for
compute on both sides of the hop. The trade is explicit: the browser talks to the
provider directly, and the server's authority is expressed through the
reservation, the entitlement check, and the execution record rather than through
the network path. Confidentiality is preserved by the policy that forbids cloud
egress for local-only tenants, not by pretending the proxy is the boundary.
