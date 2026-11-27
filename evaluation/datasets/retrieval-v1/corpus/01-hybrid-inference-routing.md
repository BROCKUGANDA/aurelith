# Hybrid inference routing

AURELITH routes every inference request to one of two execution domains, or to
both in sequence. The router is a pure function over three inputs: the caller's
requested policy, the device capability profile, and the organization policy
version. It does not call a model, and it never inspects prompt content beyond a
token estimate.

## The four policies

A request carries a policy of `auto`, `local`, `cloud`, or `hybrid`. `local`
forbids egress entirely: the request is served by the on-device model or it
fails with `LOCAL_MODEL_NOT_READY`. `cloud` forbids on-device execution, which
is what an organization sets when it wants every prompt to be attributable to a
provider audit trail. `auto` prefers local when the local model is ready and the
estimated context fits its window, and otherwise escalates to cloud. `hybrid`
deliberately plans locally first and escalates only when the local draft is
below the confidence floor or the context overflows.

## Capability profile

The capability profile is produced by a probe at startup and cached per device.
It records whether a local model API exists, whether WebGPU is available, the
device memory class, the model's declared context window, and whether the
network is currently reachable. The profile is client-reported. The server never
asserts that a local model is ready, because the server cannot see the device.

## Organization policy beats user preference

When an organization pins `localOnly`, a user who selects cloud is refused. The
refusal happens twice: the client disables the option and explains why, and the
server rejects the request with `AUTH_DENIED` carrying a policy reason. A policy
that only exists in the UI is not a policy.

## Fallback and its evidence

When cloud returns a 5xx or times out inside the request budget, the router
falls back to local if the capability profile says the local model is ready. The
response then carries `executionDomain: "local"` and a `fallbackReason`, the UI
changes the domain badge, and an audit event records the transition. A silent
fallback is a defect: the caller must be able to see which domain produced the
answer, because the two domains have different privacy properties.

## Determinism

Router decisions are explainable after the fact because the inputs are stored on
the execution record: capability profile id, policy version, task class, and the
budget. Given the same stored inputs, the same decision is produced. This is
what makes a "why did it go to the cloud" incident reviewable instead of
speculative.

## Observability of a routing decision

Every resolved decision is exported with four attributes: the requested domain,
the resolved domain, the fallback reason when one exists, and the model id. That
quadruple is what a support engineer reads first when a customer reports that an
answer "felt different". Without it, the only available explanation is a guess
about which backend served the request, and a guess cannot be closed out.
