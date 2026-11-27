import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { normaliseDomains, canConfigureSso, SsoSettings } from "../sso-settings";

const mocks = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/data/organization-repo", () => ({
  getSsoConfiguration: mocks.get,
  claimDomain: vi.fn(),
  configureSso: vi.fn(),
  removeDomainClaim: vi.fn(),
  verifyDomainClaim: vi.fn(),
}));

describe("SSO configuration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("mounts the OIDC form with loaded values instead of empty uncontrolled defaults", async () => {
    let resolve!: (value: unknown) => void;
    mocks.get.mockReturnValue(new Promise((done) => { resolve = done; }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(createElement(QueryClientProvider, { client }, createElement(SsoSettings, { orgId: "org-a" })));

    expect(screen.queryByLabelText(/^Issuer URL/)).toBeNull();
    resolve({
      configured: true,
      issuer: "https://idp.example.com",
      clientId: "client-a",
      allowedDomains: ["example.com"],
      enforced: true,
      hasSecretRef: true,
      subjectBindingCount: 2,
    });

    expect(await screen.findByDisplayValue("https://idp.example.com")).toBeTruthy();
    expect(screen.getByLabelText(/^Client ID/)).toHaveValue("client-a");
    expect(screen.getByLabelText(/^Allowed verified domains/)).toHaveValue("example.com");
    expect(screen.getByLabelText("Enforce SSO for these domains")).toBeChecked();
  });

  it("normalizes, deduplicates and rejects unverified domains", () => {
    expect(normaliseDomains(" Example.COM , example.com ")).toEqual(["example.com"]);
    expect(canConfigureSso(["example.com"], { "example.com": { verified: true, method: "dns_txt", tokenHash: "a".repeat(64), verifiedAtMs: 1 } })).toBe(true);
    expect(canConfigureSso(["other.com"], { "example.com": { verified: true } })).toBe(false);
  });
});
