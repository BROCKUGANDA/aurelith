/**
 * Password sign-in policy for a domain.
 *
 * `checkPasswordAuthAllowed` is the authority: it answers whether the address's
 * domain enforces SSO. This module only maps that answer — or its absence — to a
 * UI decision, so the mapping is testable without a backend.
 */

export interface PasswordPolicyResponse {
  readonly allowed: boolean;
  readonly orgSlug?: string;
  readonly reason?: string;
}

export type PasswordGate =
  | { readonly kind: "allow" }
  | { readonly kind: "sso"; readonly orgSlug: string | null; readonly reason: string | null }
  | { readonly kind: "unchecked"; readonly reason: string };

export function interpretPasswordPolicy(response: PasswordPolicyResponse): PasswordGate {
  if (response.allowed) return { kind: "allow" };
  const orgSlug =
    typeof response.orgSlug === "string" && response.orgSlug.trim().length > 0
      ? response.orgSlug.trim()
      : null;
  return {
    kind: "sso",
    orgSlug,
    reason: typeof response.reason === "string" && response.reason.length > 0 ? response.reason : null,
  };
}
