# SSO and MFA

Two authentication controls share one goal: make an account takeover expensive.
They are separate because they defend different populations.

## SSO is per organization

An organization can require SAML or OIDC and refuse password sign-in entirely.
The refusal happens at sign-in, not after authentication, and it names the
provider to use. Assertion replay is rejected by validating the assertion's
audience, recipient, and issue time. Just-in-time provisioning is a per-org
toggle: when enabled, a valid assertion creates a membership; when disabled, an
unknown subject is refused.

## MFA is per account, enforced per role

TOTP and WebAuthn are supported. SMS is disabled by default because SIM swap is a
cheap attack and a second factor that can be transferred by a phone call is a
weak one. Privileged roles — organization owner, administrator, billing manager,
platform administrator — require a second factor regardless of user preference.

## Step-up, not just sign-in

A sensitive action requires a fresh second factor even inside a valid session:
changing a payment method, escalating a role, deleting an account. The check is
on the action, not only on the login, because a stolen session is the failure
mode that MFA at login does not cover.

## Recovery codes

Enrolment produces single-use recovery codes. A used code is invalidated
immediately, and using one is a security notification. Recovery is the most
common bypass of a second factor, so it is treated as a factor of its own.

## What failure looks like

A missing second factor returns `MFA_REQUIRED`, not `AUTH_DENIED`. The
distinction matters: the first is a prompt, the second is a wall. Conflating them
teaches users that the product is broken when it is asking them to do something.

## Enrolment is a gate, not a nag

An account with a privileged role and no second factor is prompted once, then
blocked from privileged actions until enrolment completes. A prompt that can be
dismissed forever is not a control, and a control that arrives without explanation
is a support ticket.

## Break-glass

A platform administrator can elevate for a bounded window with a written reason
and a second approver. The elevation is recorded as an audit event, it expires on
its own, and it is read-only by default. Break-glass exists so that an incident
can be diagnosed without inventing a permanent admin backdoor, which is the usual
alternative and is always worse.
