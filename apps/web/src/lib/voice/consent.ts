import type { AurelithError } from "@/lib/domain/errors";

/**
 * Voice consent gate.
 *
 * `voice_consents/{uid}` is server-only: firestore.rules has no client match for
 * it, so this page cannot read the stored decision. The gate therefore renders
 * exactly what it knows — the decision returned by `setVoiceConsent`, or the
 * server's refusal reason — and never claims to know the stored state before a
 * call proves it.
 */
export type ConsentState =
  | { readonly status: "unknown" }
  | {
      readonly status: "granted";
      readonly policyVersion: string;
      readonly grantedAtMs: number | null;
    }
  | { readonly status: "revoked"; readonly policyVersion: string }
  | {
      readonly status: "refused-by-server";
      readonly policyVersion: string;
      readonly reason: string;
    };

export function consentAllowsActions(state: ConsentState): boolean {
  return state.status === "granted";
}

export function consentFromResponse(response: {
  readonly granted: boolean;
  readonly policyVersion: string;
  readonly grantedAtMs: number | null;
}): ConsentState {
  return response.granted
    ? {
        status: "granted",
        policyVersion: response.policyVersion,
        grantedAtMs: response.grantedAtMs,
      }
    : { status: "revoked", policyVersion: response.policyVersion };
}

/** The callable refuses with AUTH_DENIED and a reason such as `consent_missing`. */
export function consentRefusalReason(error: AurelithError): string | null {
  if (error.code !== "AUTH_DENIED") return null;
  const reason = error.context["reason"];
  if (typeof reason !== "string") return null;
  return reason.toLowerCase().includes("consent") ? reason : null;
}

export function consentFromServerRefusal(policyVersion: string, reason: string): ConsentState {
  return { status: "refused-by-server", policyVersion, reason };
}

/** The stored decision is unreadable, so a stale grant is always a possibility. */
export function consentStatusLabel(state: ConsentState): string {
  switch (state.status) {
    case "unknown":
      return "Not read from the server — the stored decision is not client-readable. Granting or calling is how this page learns it.";
    case "granted":
      return `Granted for policy ${state.policyVersion}${
        state.grantedAtMs === null ? "" : ` at ${new Date(state.grantedAtMs).toISOString()}`
      }.`;
    case "revoked":
      return `Revoked for policy ${state.policyVersion}. Voice actions are blocked until you grant again.`;
    case "refused-by-server":
      return `The server refused a voice action for policy ${state.policyVersion} (reason: ${state.reason}). Grant consent and retry.`;
  }
}
