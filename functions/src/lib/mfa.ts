/** MFA proof and organization-policy enforcement shared by callables. */
import { Collections, getDb } from "./firebase";
import { AurelithError } from "./errors";
import type { Caller } from "./authz";

export const MFA_REAUTH_MAX_AGE_MS = 60 * 60 * 1_000;

export interface MfaTokenProof {
  readonly mfa?: boolean;
  readonly authTime?: number;
}

export type MfaAssertion =
  | { readonly verified: true }
  | { readonly verified: false; readonly reason: "mfa_required" | "mfa_reauth_required" };

/** Uses SDK-verified token claims; never trusts an MFA value sent by the client. */
export function requireMfaAssertion(proof: MfaTokenProof, nowMs: number): MfaAssertion {
  if (proof.mfa !== true) return { verified: false, reason: "mfa_required" };
  if (typeof proof.authTime !== "number" || !Number.isFinite(proof.authTime) ||
      proof.authTime > nowMs || nowMs - proof.authTime > MFA_REAUTH_MAX_AGE_MS) {
    return { verified: false, reason: "mfa_reauth_required" };
  }
  return { verified: true };
}

export function assertMfaEnforced(required: boolean, assertion: MfaAssertion): void {
  if (required && !assertion.verified) {
    throw new AurelithError("AUTH_DENIED", `${assertion.reason}: a recent second-factor sign-in is required.`, {
      reason: assertion.reason,
    });
  }
}

/** Reads only the published policy; missing/legacy policies default to no MFA requirement. */
export async function assertOrganizationMfa(caller: Caller, orgId: string, nowMs: number): Promise<void> {
  if (caller.platformAdmin) return;
  const snap = await getDb()
    .collection(Collections.organizations)
    .doc(orgId)
    .collection("policy")
    .doc("current")
    .get();
  if (!snap.exists) return;
  const published = snap.get("publishedPolicy");
  if (typeof published !== "object" || published === null) return;
  if (!("enabled" in published) || !("requireMfa" in published)) return;
  if (published["enabled"] !== true || published["requireMfa"] === undefined) return;
  if (typeof published["requireMfa"] !== "boolean") {
    throw new AurelithError("AUTH_DENIED", "Organization MFA policy is malformed.", {
      reason: "mfa_policy_invalid",
    });
  }
  assertMfaEnforced(published["requireMfa"], requireMfaAssertion(caller, nowMs));
}
