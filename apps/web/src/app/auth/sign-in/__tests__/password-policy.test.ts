import { describe, expect, it } from "vitest";
import { interpretPasswordPolicy } from "../password-policy";

describe("interpretPasswordPolicy", () => {
  it("allows password sign-in when the backend allows it", () => {
    expect(interpretPasswordPolicy({ allowed: true })).toEqual({ kind: "allow" });
  });

  it("blocks password sign-in for an enforced domain and carries the org slug", () => {
    expect(
      interpretPasswordPolicy({ allowed: false, orgSlug: "acme", reason: "sso_enforced" }),
    ).toEqual({ kind: "sso", orgSlug: "acme", reason: "sso_enforced" });
  });

  it("keeps an enforced refusal even when the org slug is missing", () => {
    // The refusal must never degrade into a password attempt; the slug only
    // decides whether the SSO link can be built.
    expect(interpretPasswordPolicy({ allowed: false, reason: "sso_enforced" })).toEqual({
      kind: "sso",
      orgSlug: null,
      reason: "sso_enforced",
    });
  });

  it("treats a blank org slug as absent", () => {
    expect(interpretPasswordPolicy({ allowed: false, orgSlug: "   " })).toEqual({
      kind: "sso",
      orgSlug: null,
      reason: null,
    });
  });
});
