import { describe, expect, it } from "vitest";
import { requireMfaAssertion, assertMfaEnforced } from "../../src/lib/mfa";

describe("MFA enforcement seam", () => {
  it("accepts only a recent verified second-factor assertion", () => {
    expect(requireMfaAssertion({ mfa: true, authTime: 1_000 }, 1_100)).toEqual({ verified: true });
    expect(requireMfaAssertion({ mfa: true, authTime: 1_000 }, 3_601_100)).toEqual({ verified: false, reason: "mfa_reauth_required" });
  });

  it("fails closed when the token has no second-factor proof", () => {
    expect(requireMfaAssertion({ mfa: false, authTime: 1_000 }, 1_100)).toEqual({ verified: false, reason: "mfa_required" });
  });

  it("blocks sensitive operations when enforcement is requested without MFA", () => {
    expect(() => assertMfaEnforced(true, requireMfaAssertion({ mfa: false, authTime: 1 }, 100))).toThrow(/mfa_required/i);
    expect(() => assertMfaEnforced(false, requireMfaAssertion({ mfa: false, authTime: 1 }, 100))).not.toThrow();
  });
});
