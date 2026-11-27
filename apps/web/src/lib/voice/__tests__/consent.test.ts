import { describe, expect, it } from "vitest";
import { AurelithError } from "@/lib/domain/errors";
import {
  consentAllowsActions,
  consentFromResponse,
  consentFromServerRefusal,
  consentRefusalReason,
  consentStatusLabel,
} from "@/lib/voice/consent";

describe("voice consent gate", () => {
  it("blocks every action while the stored decision is unknown", () => {
    const state = { status: "unknown" as const };
    expect(consentAllowsActions(state)).toBe(false);
    expect(consentStatusLabel(state)).toContain("not client-readable");
  });

  it("allows actions after a grant response and keeps the policy version", () => {
    const state = consentFromResponse({
      granted: true,
      policyVersion: "2026-01",
      grantedAtMs: 1_700_000_000_000,
    });
    expect(consentAllowsActions(state)).toBe(true);
    expect(state).toMatchObject({ status: "granted", policyVersion: "2026-01" });
    expect(consentStatusLabel(state)).toContain("2026-01");
  });

  it("blocks actions after a revoke response", () => {
    const state = consentFromResponse({
      granted: false,
      policyVersion: "2026-01",
      grantedAtMs: null,
    });
    expect(consentAllowsActions(state)).toBe(false);
    expect(consentStatusLabel(state)).toContain("blocked");
  });

  it("records a server refusal as refused-by-server, not as consent", () => {
    const state = consentFromServerRefusal("2026-01", "consent_missing");
    expect(consentAllowsActions(state)).toBe(false);
    expect(consentStatusLabel(state)).toContain("consent_missing");
  });

  it("recognises consent refusals and ignores unrelated AUTH_DENIED", () => {
    const consent = new AurelithError("AUTH_DENIED", { context: { reason: "consent_missing" } });
    const tenant = new AurelithError("AUTH_DENIED", { context: { reason: "org_mismatch" } });
    const other = new AurelithError("ENTITLEMENT_DENIED", { context: { reason: "consent_missing" } });
    expect(consentRefusalReason(consent)).toBe("consent_missing");
    expect(consentRefusalReason(tenant)).toBeNull();
    expect(consentRefusalReason(other)).toBeNull();
  });
});
