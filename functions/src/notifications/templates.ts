/**
 * Notification templates (typed functions, plain-text first).
 *
 * Every template returns `{subject, text, html}`. HTML is generated locally from
 * escaped values — no remote assets, no template engine, no user-supplied markup.
 */

export const NOTIFICATION_KINDS = [
  "payment_succeeded",
  "payment_failed",
  "subscription_suspended",
  "approval_requested",
  "agent_run_failed",
  "security_alert",
  "integration_webhook_dropped",
  "integration_degraded",
  "approval_expired",
  "operations_alert",
] as const;

export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export type NotificationCategory = "billing" | "agents" | "security" | "product";

export interface RenderedTemplate {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
  readonly category: NotificationCategory;
}

export interface PaymentSucceededData {
  readonly orgName: string;
  readonly planKey: string;
  readonly amountMinor: number;
  readonly currency: string;
}

export interface PaymentFailedData {
  readonly orgName: string;
  readonly planKey: string;
  readonly attempt: number;
  readonly nextAttemptAtMs?: number;
}

export interface SubscriptionSuspendedData {
  readonly orgName: string;
  readonly planKey: string;
  readonly periodEndMs: number;
}

export interface ApprovalRequestedData {
  readonly runId: string;
  readonly agentId: string;
  readonly approvalId: string;
  readonly stepIndex: number;
  readonly expiresAtMs: number;
}

export interface AgentRunFailedData {
  readonly runId: string;
  readonly agentId: string;
  readonly errorCode: string;
}

export interface IntegrationWebhookDroppedData {
  readonly integrationId: string;
  readonly event: string;
  readonly attempts: number;
  readonly atMs: number;
}

export interface IntegrationDegradedData {
  readonly integrationId: string;
  readonly provider: string;
  readonly errorCode: string;
  readonly attempts: number;
  readonly atMs: number;
}

export interface OperationsAlertData {
  readonly job: string;
  readonly message: string;
  readonly atMs: number;
}

export interface ApprovalExpiredData {
  readonly runId: string;
  readonly nodeId: string;
  readonly atMs: number;
}

export interface SecurityAlertData {
  readonly event: "mfa_enrolled" | "mfa_changed" | "new_device" | "device_revoked";
  readonly atMs: number;
  readonly deviceName?: string;
}

export type NotificationData =
  | PaymentSucceededData
  | PaymentFailedData
  | SubscriptionSuspendedData
  | ApprovalRequestedData
  | AgentRunFailedData
  | SecurityAlertData
  | IntegrationWebhookDroppedData
  | IntegrationDegradedData
  | ApprovalExpiredData
  | OperationsAlertData;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatMoney(amountMinor: number, currency: string): string {
  const major = (amountMinor / 100).toFixed(2);
  return `${major} ${currency.toUpperCase()}`;
}

function formatUtc(ms: number): string {
  return new Date(ms).toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

function render(subject: string, lines: readonly string[], category: NotificationCategory): RenderedTemplate {
  const text = lines.join("\n");
  const html =
    `<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;line-height:1.5">` +
    `<h2 style="margin:0 0 12px">${escapeHtml(subject)}</h2>` +
    lines.map((line) => `<p style="margin:0 0 8px">${escapeHtml(line)}</p>`).join("") +
    `</div>`;
  return { subject, text, html, category };
}

export function renderTemplate(kind: NotificationKind, data: NotificationData): RenderedTemplate {
  switch (kind) {
    case "integration_degraded": {
      const degraded = data as IntegrationDegradedData;
      return render(
        "Integration degraded",
        [
          `Integration ${degraded.integrationId} (${degraded.provider}) failed its health check ${degraded.attempts} times.`,
          `Error: ${degraded.errorCode} at ${formatUtc(degraded.atMs)}.`,
          "Deliveries are paused until the next successful probe.",
        ],
        "product",
      );
    }
    case "operations_alert": {
      const alert = data as OperationsAlertData;
      return render(
        "Operations alert",
        [`${alert.job}: ${alert.message}`, `At ${formatUtc(alert.atMs)}.`],
        "product",
      );
    }
    case "approval_expired": {
      const expired = data as ApprovalExpiredData;
      return render(
        "Approval expired",
        [
          `The approval for run ${expired.runId} (step ${expired.nodeId}) expired at ${formatUtc(expired.atMs)}.`,
          "The run was stopped; start it again when you are ready to decide.",
        ],
        "agents",
      );
    }
    case "integration_webhook_dropped": {
      const dropped = data as IntegrationWebhookDroppedData;
      return render(
        "Webhook delivery dropped",
        [
          `Deliveries for integration ${dropped.integrationId} stopped after ${dropped.attempts} attempts.`,
          `Event: ${dropped.event} at ${formatUtc(dropped.atMs)}.`,
          "Reconnect the integration or check the receiver, then replay the event.",
        ],
        "agents",
      );
    }
    case "payment_succeeded": {
      const payment = data as PaymentSucceededData;
      return render(
        "Payment received",
        [
          `We received ${formatMoney(payment.amountMinor, payment.currency)} for ${payment.orgName}.`,
          `Plan: ${payment.planKey}. Your subscription is active.`,
        ],
        "billing",
      );
    }
    case "payment_failed": {
      const failed = data as PaymentFailedData;
      return render(
        "Payment failed",
        [
          `The payment for ${failed.orgName} (plan ${failed.planKey}) did not go through.`,
          `Attempt ${failed.attempt + 1}.`,
          failed.nextAttemptAtMs === undefined
            ? "We will retry automatically."
            : `Next attempt: ${formatUtc(failed.nextAttemptAtMs)}.`,
          "Your access continues during the grace period.",
        ],
        "billing",
      );
    }
    case "subscription_suspended": {
      const suspended = data as SubscriptionSuspendedData;
      return render(
        "Subscription suspended",
        [
          `${suspended.orgName} has been suspended because the period ending ${formatUtc(suspended.periodEndMs)} was not paid.`,
          `Plan: ${suspended.planKey}.`,
          "Stored knowledge remains readable; paid features are disabled until payment is resolved.",
        ],
        "billing",
      );
    }
    case "approval_requested": {
      const approval = data as ApprovalRequestedData;
      return render(
        "Approval required",
        [
          `Agent ${approval.agentId} is waiting for approval to run step ${approval.stepIndex}.`,
          `Run: ${approval.runId}. Request: ${approval.approvalId}.`,
          `The request expires at ${formatUtc(approval.expiresAtMs)}.`,
        ],
        "agents",
      );
    }
    case "agent_run_failed": {
      const failed = data as AgentRunFailedData;
      return render(
        "Agent run failed",
        [
          `Run ${failed.runId} for agent ${failed.agentId} failed.`,
          `Error: ${failed.errorCode}.`,
          "Open the run log for the step that failed.",
        ],
        "agents",
      );
    }
    case "security_alert": {
      const alert = data as SecurityAlertData;
      const description =
        alert.event === "mfa_enrolled"
          ? "Multi-factor authentication was enabled."
          : alert.event === "mfa_changed"
            ? "Your multi-factor authentication settings changed."
            : alert.event === "device_revoked"
              ? "A device was removed from your account."
              : `A new device signed in${alert.deviceName === undefined ? "" : `: ${alert.deviceName}`}.`;
      return render(
        "Security alert",
        [
          description,
          `Time: ${formatUtc(alert.atMs)}.`,
          "If this was not you, revoke the device and change your password immediately.",
        ],
        "security",
      );
    }
  }
}
