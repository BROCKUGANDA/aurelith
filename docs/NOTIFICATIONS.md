# AURELITH — Notifications

**Snapshot 2026-11-26, turn 14.** Derived from `functions/src/notifications/*` (templates, create, prefs,
email, **push**, **digest**, devices, security) and the producers that call into it. The in-app document is
the contract; email and push are best-effort and each channel's outcome is stored on that document.

Nine template kinds, three transports (`inApp`, `email`, `push`), one daily digest, and a 25-token device
cap. Evidence: `functions/test-results/unit.log` (**440 tests / 30 files**, `# exit: 0`) —
`notifications.test.ts` (19) and `notifications-push-digest.test.ts` (8) — and
`functions/test-results/integration.log` (**129 / 11**, `# exit: 0`) — `digest.integration.test.ts` (2).

---

## 1. Templates (nine kinds, typed)

`NOTIFICATION_KINDS` in `functions/src/notifications/templates.ts`. Each kind has a data interface, so a
producer cannot render a template with a missing field — the compiler stops it.

| Kind | Category | Data | Subject line |
|---|---|---|---|
| `payment_succeeded` | `billing` | `{ orgName, planKey, amountMinor, currency }` | payment confirmed |
| `payment_failed` | `billing` | `{ orgName, planKey, attempt, nextAttemptAtMs? }` | payment failed, retry scheduled |
| `subscription_suspended` | `billing` | `{ orgName, planKey, periodEndMs }` | subscription suspended |
| `approval_requested` | `agents` | `{ runId, agentId, approvalId, stepIndex, expiresAtMs }` | an agent run needs your approval |
| `approval_expired` | `agents` | `{ runId, nodeId, atMs }` | approval expired |
| `agent_run_failed` | `agents` | `{ runId, agentId, errorCode }` | agent run failed |
| `integration_webhook_dropped` | `agents` | `{ integrationId, event, attempts, atMs }` | webhook delivery dropped |
| `security_alert` | `security` | `{ event, atMs }` (`mfa_enrolled`/`mfa_changed`/`new_device`/…) + optional `deviceName` | security notice |
| `integration_degraded` | **`product`** | `{ integrationId, provider, errorCode, attempts, atMs }` | integration degraded |

The `product` category exists for the connector-health alert (X4). It was previously emitted — wrongly — as
a `security_alert` with a `new_device` payload; the payload now names the integration, the provider, the
error code and the attempt count.

`renderTemplate(kind, data)` returns `{ subject, text, html, category }`:

- **Plain text first.** The text body is the primary artefact and is what a plain-text mail client, a
  log, or a future push payload would carry.
- **HTML is generated locally** from escaped values — no template engine, no remote assets, no
  user-supplied markup interpolated raw. `orgName` is escaped, not concatenated.
- **No free-form body.** The in-app record carries rendered `title`/`body` (plain text) plus `data`
  (ids and amounts) for deep links. A producer cannot inject arbitrary prose, which is what keeps the
  six kinds auditable.

---

## 2. Deterministic ids and duplicate handling

```
notificationId = ntf_<sha256(uid + "\n" + kind + "\n" + idempotencyKey)[:28]>
```

The id is a function of the recipient, the kind and the producer's idempotency key, so a retried
producer — a redelivered webhook, a retried Cloud Function, a replayed scheduler tick — collides on the
same document and returns `{ duplicated: true }` instead of notifying twice. `idempotencyKeyHash` is
stored alongside so an operator can tell which producer key made the row without storing the key itself.

`createNotification` returns `{ notificationId, duplicated, inApp, email, reason? }`; delivery problems
never fail the caller's transaction.

---

## 3. Preference gating matrix

Source: `users.notificationPrefs` (`docs/DATABASE.md` §3.1), keyed by category, each entry
`{ inApp, email, push, digest, quietHours { startHour, endHour } }`.

**Default when absent is *not* "all channels on"**, whatever the file's header comment says. `prefsFor`
returns `{}` for a missing map, and `shouldDeliver` then reads: `inApp !== false` → **in-app on**;
`email === true` → **email off**; `push === true` → **push off**. So the safe default is "tell me in the
app, do not send me mail". (`functions/src/notifications/prefs.ts:55-95`; the comment at the top of the
file is wrong and is worth fixing in code — this document states the behaviour.)

| Category | in-app | email | push | quiet hours | Notes |
|---|---|---|---|---|---|
| `security` | **always** (`security_always_in_app`) | gated | gated | applies to email/push | a security alert the user could silence is not an alert |
| `billing` | gated (`in_app_disabled`) | gated, default **off** | gated, default off | applies to email/push | billing defaults to in-app only |
| `agents` | gated | gated | gated | applies to email/push | approval + run failures + digest push |
| `product` | gated | gated | gated | applies to email/push | connector health (`integration_degraded`) |

Rules, in evaluation order (`functions/src/notifications/prefs.ts:66-95`):

1. **`security` + `inApp` → delivered, always**, before any preference is read.
2. Channel disabled (`inApp !== false` for in-app; `email === true`; `push === true`) → not delivered,
   reason `in_app_disabled` / `email_disabled` / `push_disabled`.
3. **Quiet hours suppress email and push only** — never in-app. `isQuietHours` treats
   `startHour <= endHour` as a same-day window and otherwise as a wrap-around one.
4. **Quiet hours are evaluated in UTC.** There is no per-user timezone math (`users.timezone` is stored
   and not read by this path) — an honest limitation, listed in §6.

`digest` is stored and acted on: `digestEnabled` returns true when **any** category has `digest: true`, and the weekly Monday job (§4.4) sends one consented summary.

---

## 4. Channels

### 4.1 In-app

A `notifications/{id}` document with `title`/`body`/`data`. This is the only channel that is a delivery
guarantee.

### 4.2 Email

`channels.email` records one of:

| Value | Meaning |
|---|---|
| `pending` | written at create time when the decision allowed sending |
| `sent` | the transport accepted the message (`emailMessageId` stored) |
| `failed` | the transport threw (`emailReason` stored) |
| `skipped` | a preference or a quiet window suppressed it (`emailReason` = the decision reason) |
| `no_address` | the user has no `email` on the profile |
| `not_configured` | the adapter is `disabled` — **no send attempted**, and `emailReason` names the missing variable |

Transports (`functions/src/notifications/email.ts`):

| Provider id | Implementation |
|---|---|
| `smtp` | `nodemailer` over `AURELITH_SMTP_HOST` / `_PORT` / `_USER` / `_PASS` / `_FROM` |
| `disabled` | a real adapter: throws `ConfigurationError` naming the missing variable and **never attempts a send** |

The `disabled` adapter exists so "no SMTP configured" is a recorded outcome on the notification rather
than a silent drop or a crash in the producer's transaction.

### 4.3 Push (X: FCM transport)

`functions/src/notifications/push.ts` is the transport; `devices.ts` is the registration surface.

| Piece | Value |
|---|---|
| Provider interface | `PushProvider` with `id: "fcm" \| "disabled"`, `configured`, `send(messages)` |
| Enabled by | `AURELITH_PUSH_ENABLED === "true"`; otherwise `DisabledPushProvider`, which throws `ConfigurationError("AURELITH_PUSH_ENABLED", …)` and never sends |
| Batch size | `FCM_BATCH_SIZE = 500` per `sendEach` call |
| Devices | `users.devices[{token, platform, lastSeenAtMs}]`, cap **25** (`MAX_DEVICES_PER_USER`), newest first |
| Pruned on | `messaging/registration-token-not-registered`, `messaging/invalid-registration-token` — and **only** those; a transient error keeps the token |
| Callables | `registerDeviceToken({ token: 20..4096, platform: web\|ios\|android })`, `removeDeviceToken({ token })` |

The decision (shared with email, `shouldSendPush`):

1. no device → `no_device_token`;
2. `category === "security"` → sends, **bypassing quiet hours and the push preference**, but still requires a
   token (an alert the user could silence is not an alert);
3. otherwise the category's (or `default`) `push` preference must be `true`, and quiet hours suppress it.

`sendPushToUser` returns `{ delivered, prunedTokens, reason? }`. Pruning is **returned, not applied** — the
caller owns the user-document write, so a push can never mutate the profile inside someone else's
transaction.

**Where push is actually wired (DIFFERS from the obvious reading).** `sendPushToUser` is called from exactly
one place in the codebase: `notifications/digest.ts`. `createNotification` writes the in-app document and
sends **email only** — it never touches `users.devices`, and `channels.push` is not written by the generic
producer at all. So today:

- a `security_alert` is in-app and email, **not** push, despite `shouldSendPush` returning
  `security_bypasses_quiet_hours`;
- the only push a user can receive is the daily digest (`"Your AURELITH digest"`), and only when
  `default.push === true` and outside quiet hours.

The transport, cap, pruning codes and preference gate are real and tested; the per-event wiring is not. That
is the gap, and §6 lists it.

`channels.push` (digest marker only) is one of `sent`, `skipped`, `no_device_token`, `push_disabled`,
`push_not_configured`, or the provider reason.

**Consequence worth knowing.** The security trigger keys `new_device` on `devices.length` growing (see §5).
Now that `devices` is the FCM token list, **registering a push token emits a "new device" security alert**,
and the token record has no `name`, so the alert carries no device name. This is a real behaviour change from
the token migration, not a documentation artefact.

### 4.4 Digest

`sendDigestWeekly` — `0 7 * * 1` UTC, 540 s, 256 MiB, `retryCount: 0`.

| Property | Value |
|---|---|
| Opt-in | `digest: true` on **any** category; a missing prefs map means off |
| Window | unread, in-app-visible notifications newer than `users.digestSentAt`, `limit(200)` |
| Consent | only categories whose email channel is enabled and outside quiet hours |
| Excluded | `kind === "digest"` (the marker itself) |
| Content | counts by kind + the **5** most recent titles, one plain-text body |
| Channels | email when configured; push when enabled and outside quiet hours |
| Marker | `digest_markers/{dgst_<hash(uid,ISO-week)>}`, claimed before sending |
| Dedupe | marker exists → `skipped_duplicate` for the same ISO week |
| Scan bound | 2 000 users per run, pages of 300, cursor persisted in `platform_config/digest_cursor` |

At-most-once per ISO week, per user: a crash after the claim loses that week's digest rather than
sending twice. The persisted scan cursor prevents users after the first page from being starved.

---

## 5. The wired producers

| Trigger | File:line | Kind(s) | Idempotency key |
|---|---|---|---|
| `invoice.paid` (webhook → lifecycle) | `functions/src/billing/lifecycle.ts:261` | `payment_succeeded` | provider event id |
| `invoice.payment_failed` | `functions/src/billing/lifecycle.ts:373` | `payment_failed` | provider event id |
| Grace expiry (daily scheduler → suspend) | `functions/src/billing/lifecycle.ts:433` | `subscription_suspended` | `subscriptionId` + `suspendedAt` |
| Approval gate reached in a run | `functions/src/modules/agent-runs.ts:399` | `approval_requested` | run id + approval id |
| Run terminates in failure | `functions/src/modules/agent-runs.ts:420` | `agent_run_failed` | run id + error code |
| `users/{uid}` MFA or device diff | `functions/src/notifications/security.ts` (`onUserSecurityChanged`) | `security_alert` | `security:<uid>:<updatedAt>:<event>` |
| Approval TTL sweep (every 5 min) | `functions/src/workflows/expiry.ts` | `approval_expired` | `approval_expired:<runId>:<approvalId>` |
| Integration health transition | `functions/src/integrations/callables.ts` (`runHealthCheck`) | `integration_degraded` | `integration_degraded:<integrationId>:<circuitOpenUntilMs>` |
| Webhook delivery give-up | `functions/src/integrations/deliveries.ts` | `integration_webhook_dropped` | `webhook_dropped:<deliveryId>` |
| Daily digest (07:00 UTC) | `functions/src/notifications/digest.ts` | marker `kind: "digest"` (no template) | `dgst_<hash(uid,day)>` |

That is **ten producer rows** and eleven `notifyUser` / `notifyOrgAdmins` call sites (the expiry sweep notifies for workflow and agent runs separately). The security trigger is a Firestore `onDocumentUpdated` on
`users/{uid}` with `retry: false`: it diffs `mfa.enrolled` and `devices.length` between before/after and
emits `security_alert` with `mfa_enrolled` / `mfa_changed` / `new_device` (the event name is `new_device`,
not `device_added`; `deviceName` is included only when the record has a `name`). `retry: false` is
deliberate — a retried security notification is noise, and the in-app row is idempotent anyway.

DIFFERS → because `users.devices` is now the FCM token list and has no `name` field, registering a push token
raises a nameless `new_device` security alert. The diff is on `devices.length`, so removing a token (cap
eviction or `removeDeviceToken`) never alerts.

---

## 6. Implemented behavior and remaining limitations

| Item | Reality |
|---|---|
| **Signed unsubscribe** | implemented through `/unsubscribe` and `unsubscribeNotificationDigest`; tokens use the invite-signing secret, expire after 30 days and disable digest delivery without weakening security in-app alerts |
| **Digest is at-most-once** | the marker is claimed before sending, so a crash after the claim loses that week; there is no retry or resend |
| **Digest backlog alert** | cursor persistence exists, but no metric/alert is emitted when the 2 000-user cap is hit |
| **Template i18n** | all nine templates are English-only; there is no message catalog and no locale resolution |
| **Quiet-hours timezone** | UTC only; `users.timezone` exists and is not read by the gate |
| **Email retries** | best-effort and never retried by us — the SMTP provider's retry policy is the only one |
| **Push retries** | one `sendEach` per digest; a transient FCM error is recorded as the channel outcome and not retried |
| **Push is per-event** | `createNotification` calls `sendPushToUser`; security, approval, billing and other events use the same preference/quiet-hour gate |
| **Notification preference UI** | `/app/settings/notifications` reads and writes category/channel preferences |
| **Read receipts / inbox API** | `/app/notifications` reads owner-scoped documents and updates only `readAt` |
| **Pruned tokens** | the push caller applies returned pruning to the user's device list |

## 7. Reading a delivery problem

When someone says "I never got the email", the order to check is:

1. `notifications/{id}` exists? If not, the producer's idempotency key collided (ask for the key) or the
   producer never ran (check the audit event for the transition).
2. `channels.email` value — `skipped` names a preference or quiet window, `no_address` names a profile
   gap, `not_configured` names the missing env var, `failed` names a transport error.
3. The prefs document: `users/{uid}.notificationPrefs.<category>.email` must be `true` — the default is
   off for email.
4. Quiet hours: a window of `22 → 7` in UTC suppresses email for nine hours a day, and there is no
   timezone correction yet.

That sequence is ordered so the cheapest check comes first, and every step names the artefact that
answers it.
