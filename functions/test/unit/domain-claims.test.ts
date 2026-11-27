/** Domain claims: normalisation, structural verification gate, DNS/HTTPS checks. */
import { describe, expect, it } from "vitest";
import { sha256Hex } from "../../src/lib/audit";
import {
  CLAIM_METHODS,
  MAX_DOMAIN_CLAIMS,
  evaluateDnsTxt,
  evaluateHttpsFile,
  isClaimMethod,
  isVerifiedDomainClaim,
  normaliseDomain,
  readDomainClaim,
  verificationHttpsUrl,
  verificationTxtName,
  verificationTxtValue,
} from "../../src/domains/claims";

const TOKEN = "token-value-abc123";
const TOKEN_HASH = sha256Hex(verificationTxtValue(TOKEN));
const NOW = Date.UTC(2026, 0, 15, 12, 0, 0);

interface WireShape {
  readonly code?: string;
  readonly reason?: string;
}

/** Structural read of an AurelithError's wire fields without asserting a shape. */
function wireOf(value: unknown): WireShape {
  if (typeof value !== "object" || value === null) return {};
  const code = "code" in value && typeof value.code === "string" ? value.code : undefined;
  const errorDetails = "details" in value && typeof value.details === "object" && value.details !== null ? value.details : undefined;
  const reason =
    errorDetails !== undefined && "reason" in errorDetails && typeof errorDetails.reason === "string"
      ? errorDetails.reason
      : undefined;
  return { ...(code === undefined ? {} : { code }), ...(reason === undefined ? {} : { reason }) };
}

function claim(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    verified: true,
    method: "dns_txt",
    tokenHash: TOKEN_HASH,
    requestedAtMs: NOW,
    requestedBy: "admin-1",
    verifiedAtMs: NOW + 1_000,
    verifiedBy: "admin-1",
    ...overrides,
  };
}

describe("normaliseDomain", () => {
  it("lowercases and strips one trailing root dot", () => {
    expect(normaliseDomain("Example.COM.")).toBe("example.com");
    expect(normaliseDomain("  sub.example.co.uk  ")).toBe("sub.example.co.uk");
  });

  it("rejects non-DNS input with DOCUMENT_INVALID", () => {
    for (const bad of ["", "x", "bad_domain.com", "-bad.com", "bad-.com", "http://example.com", "example.com/path", "a..b"]) {
      let caught: unknown;
      try {
        normaliseDomain(bad);
      } catch (error) {
        caught = error;
      }
      expect(caught, `expected rejection for ${JSON.stringify(bad)}`).toBeDefined();
      expect(wireOf(caught).code).toBe("DOCUMENT_INVALID");
    }
  });

  it("rejects a domain longer than 253 characters", () => {
    let caught: unknown;
    try {
      normaliseDomain(`${"a".repeat(250)}.com`);
    } catch (error) {
      caught = error;
    }
    expect(wireOf(caught).reason).toBe("domain_invalid");
  });
});

describe("verification records", () => {
  it("derives the exact DNS name, TXT value, and https path", () => {
    expect(verificationTxtName("example.com")).toBe("_aurelith-verification.example.com");
    expect(verificationTxtValue(TOKEN)).toBe(`aurelith-verify=${TOKEN}`);
    expect(verificationHttpsUrl("example.com")).toBe("https://example.com/.well-known/aurelith-verification.txt");
  });

  it("accepts exactly the two documented methods", () => {
    expect(CLAIM_METHODS).toEqual(["dns_txt", "https_file"]);
    expect(isClaimMethod("dns_txt")).toBe(true);
    expect(isClaimMethod("https_file")).toBe(true);
    expect(isClaimMethod("email")).toBe(false);
    expect(isClaimMethod(undefined)).toBe(false);
  });

  it("caps claims at 10 per organization", () => {
    expect(MAX_DOMAIN_CLAIMS).toBe(10);
  });
});

describe("isVerifiedDomainClaim (structural gate)", () => {
  it("accepts a fully server-written verified record", () => {
    expect(isVerifiedDomainClaim(claim())).toBe(true);
  });

  it("rejects a bare boolean, the takeover primitive", () => {
    expect(isVerifiedDomainClaim({ verified: true })).toBe(false);
  });

  it("rejects verified without provenance", () => {
    expect(isVerifiedDomainClaim(claim({ verifiedAtMs: undefined }))).toBe(false);
    expect(isVerifiedDomainClaim(claim({ verifiedBy: undefined }))).toBe(true);
    expect(isVerifiedDomainClaim(claim({ verifiedAtMs: 0 }))).toBe(false);
    expect(isVerifiedDomainClaim(claim({ method: "email" }))).toBe(false);
    expect(isVerifiedDomainClaim(claim({ tokenHash: "short" }))).toBe(false);
  });

  it("rejects unverified, non-object and missing records", () => {
    expect(isVerifiedDomainClaim(claim({ verified: false }))).toBe(false);
    expect(isVerifiedDomainClaim(null)).toBe(false);
    expect(isVerifiedDomainClaim("verified")).toBe(false);
    expect(isVerifiedDomainClaim(undefined)).toBe(false);
  });

  it("reads only well-formed records", () => {
    expect(readDomainClaim({ verified: true })).toBeNull();
    expect(readDomainClaim(claim())?.method).toBe("dns_txt");
  });
});

describe("evaluateDnsTxt", () => {
  it("succeeds when any TXT record hashes to the stored hash", async () => {
    const outcome = await evaluateDnsTxt({
      domain: "example.com",
      tokenHash: TOKEN_HASH,
      resolveTxt: async () => [["unrelated"], [verificationTxtValue(TOKEN)]],
    });
    expect(outcome).toEqual({ verified: true });
  });

  it("joins chunked TXT records before hashing", async () => {
    const value = verificationTxtValue(TOKEN);
    const outcome = await evaluateDnsTxt({
      domain: "example.com",
      tokenHash: TOKEN_HASH,
      resolveTxt: async () => [[value.slice(0, 8), value.slice(8)]],
    });
    expect(outcome).toEqual({ verified: true });
  });

  it("reports dns_record_mismatch for a wrong or missing record", async () => {
    const wrong = await evaluateDnsTxt({
      domain: "example.com",
      tokenHash: TOKEN_HASH,
      resolveTxt: async () => [[verificationTxtValue("other-token")]],
    });
    expect(wrong).toEqual({ verified: false, reason: "dns_record_mismatch" });
    const empty = await evaluateDnsTxt({ domain: "example.com", tokenHash: TOKEN_HASH, resolveTxt: async () => [] });
    expect(empty).toEqual({ verified: false, reason: "dns_record_mismatch" });
  });

  it("reports dns_lookup_failed when the resolver throws", async () => {
    const outcome = await evaluateDnsTxt({
      domain: "example.com",
      tokenHash: TOKEN_HASH,
      resolveTxt: async () => {
        throw new Error("ENOTFOUND");
      },
    });
    expect(outcome).toEqual({ verified: false, reason: "dns_lookup_failed" });
  });
});

describe("evaluateHttpsFile", () => {
  it("succeeds when the well-known file matches", async () => {
    const outcome = await evaluateHttpsFile({
      domain: "example.com",
      tokenHash: TOKEN_HASH,
      fetchImpl: (async () => new Response(verificationTxtValue(TOKEN), { status: 200 })) as typeof fetch,
    });
    expect(outcome).toEqual({ verified: true });
  });

  it("reports https_fetch_failed for a non-2xx response or transport error", async () => {
    const notFound = await evaluateHttpsFile({
      domain: "example.com",
      tokenHash: TOKEN_HASH,
      fetchImpl: (async () => new Response("nope", { status: 404 })) as typeof fetch,
    });
    expect(notFound).toEqual({ verified: false, reason: "https_fetch_failed" });
    const unreachable = await evaluateHttpsFile({
      domain: "example.com",
      tokenHash: TOKEN_HASH,
      fetchImpl: (async () => {
        throw new Error("ECONNREFUSED");
      }) as typeof fetch,
    });
    expect(unreachable).toEqual({ verified: false, reason: "https_fetch_failed" });
  });

  it("reports https_content_mismatch for wrong or oversized bodies", async () => {
    const wrong = await evaluateHttpsFile({
      domain: "example.com",
      tokenHash: TOKEN_HASH,
      fetchImpl: (async () => new Response("aurelith-verify=wrong", { status: 200 })) as typeof fetch,
    });
    expect(wrong).toEqual({ verified: false, reason: "https_content_mismatch" });
    const oversized = await evaluateHttpsFile({
      domain: "example.com",
      tokenHash: TOKEN_HASH,
      fetchImpl: (async () => new Response("x".repeat(5_000), { status: 200 })) as typeof fetch,
    });
    expect(oversized).toEqual({ verified: false, reason: "https_content_mismatch" });
  });
});
