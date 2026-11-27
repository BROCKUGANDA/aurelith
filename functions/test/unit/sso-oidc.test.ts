/** OIDC verification matrix with injected JWKS (no network, no live IdP). */
import { describe, expect, it } from "vitest";
import { generateKeyPairSync, sign as cryptoSign, type KeyObject } from "node:crypto";
import {
  assertEmailDomainAllowed,
  decodeJwt,
  emailDomain,
  hmacSignForTest,
  passwordRefusalForDomain,
  ssoNonceHash,
  ssoStateDocumentId,
  verifyIdTokenWithJwks,
  type JwksDocument,
} from "../../src/sso/oidc";
import { assertNoTokenMaterial } from "../../src/integrations/types";

const NOW = Date.UTC(2026, 0, 15, 12, 0, 0);
const NOW_S = Math.floor(NOW / 1000);
const ISSUER = "https://idp.example.com";
const CLIENT_ID = "aurelith-client";
const NONCE = "nonce-value-1234567890";

const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });

function jwk(pair: { publicKey: KeyObject }, kid: string, alg: string): Record<string, unknown> {
  return { ...(pair.publicKey.export({ format: "jwk" }) as Record<string, unknown>), kid, alg, use: "sig" };
}

const rsaJwk = jwk(rsa, "rsa-1", "RS256");
const ecJwk = jwk(ec, "ec-1", "ES256");

function b64(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function signToken(params: {
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
  privateKey?: KeyObject;
  alg?: "RS256" | "ES256";
  signatureOverride?: Buffer;
}): string {
  const signingInput = Buffer.from(`${b64(params.header)}.${b64(params.payload)}`);
  let signature = params.signatureOverride;
  if (signature === undefined && params.privateKey !== undefined) {
    signature =
      params.alg === "ES256"
        ? cryptoSign("SHA256", signingInput, { key: params.privateKey, dsaEncoding: "ieee-p1363" })
        : cryptoSign("RSA-SHA256", signingInput, params.privateKey);
  }
  if (signature === undefined) throw new Error("signature required");
  return `${signingInput.toString("utf8")}.${signature.toString("base64url")}`;
}

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    iss: ISSUER,
    aud: CLIENT_ID,
    azp: CLIENT_ID,
    sub: "subject-1",
    email: "Person@Example.COM",
    email_verified: true,
    nonce: NONCE,
    iat: NOW_S - 10,
    exp: NOW_S + 300,
    ...overrides,
  };
}

function rsaToken(claimOverrides: Record<string, unknown> = {}, headerOverrides: Record<string, unknown> = {}): string {
  return signToken({
    header: { alg: "RS256", typ: "JWT", kid: "rsa-1", ...headerOverrides },
    payload: payload(claimOverrides),
    privateKey: rsa.privateKey,
    alg: "RS256",
  });
}

const expectation = { issuer: ISSUER, clientId: CLIENT_ID, nonce: NONCE, nowMs: NOW };
const loader = (keys: Array<Record<string, unknown>>) => async () => ({ keys } as unknown as JwksDocument);

async function rejects(token: string, reason: string, loadJwks = loader([rsaJwk])): Promise<void> {
  let caught: unknown;
  try {
    await verifyIdTokenWithJwks({ idToken: token, expectation, loadJwks });
  } catch (error) {
    caught = error;
  }
  expect(caught, `expected rejection ${reason}`).toBeDefined();
  const detail = (caught as { details?: { reason?: string } }).details;
  expect(detail?.reason).toBe(reason);
}

describe("OIDC ID-token verification", () => {
  it("accepts a valid RS256 token and normalises the email", async () => {
    await expect(
      verifyIdTokenWithJwks({ idToken: rsaToken(), expectation, loadJwks: loader([rsaJwk]) }),
    ).resolves.toMatchObject({ subject: "subject-1", email: "person@example.com", emailVerified: true });
  });

  it("rejects a wrong issuer, audience and azp", async () => {
    await rejects(rsaToken({ iss: "https://evil.example.com" }), "issuer_mismatch");
    await rejects(rsaToken({ aud: "other-client" }), "audience_mismatch");
    await rejects(rsaToken({ azp: "other-client" }), "azp_mismatch");
  });

  it("rejects a wrong nonce and a nonce hash mismatch", async () => {
    await rejects(rsaToken({ nonce: "wrong" }), "nonce_mismatch");
    let caught: unknown;
    try {
      await verifyIdTokenWithJwks({
        idToken: rsaToken(),
        expectation: { ...expectation, nonce: undefined, nonceHash: ssoNonceHash("different") },
        loadJwks: loader([rsaJwk]),
      });
    } catch (error) {
      caught = error;
    }
    expect((caught as { details?: { reason?: string } }).details?.reason).toBe("nonce_mismatch");
  });

  it("applies exp and nbf skew of 120s", async () => {
    await expect(
      verifyIdTokenWithJwks({ idToken: rsaToken({ exp: NOW_S - 60 }), expectation, loadJwks: loader([rsaJwk]) }),
    ).resolves.toBeDefined();
    await rejects(rsaToken({ exp: NOW_S - 121 }), "token_expired");
    await expect(
      verifyIdTokenWithJwks({ idToken: rsaToken({ nbf: NOW_S + 60 }), expectation, loadJwks: loader([rsaJwk]) }),
    ).resolves.toBeDefined();
    await rejects(rsaToken({ nbf: NOW_S + 121 }), "token_not_yet_valid");
    await rejects(rsaToken({ iat: NOW_S + 121 }), "iat_in_future");
  });

  it("never accepts alg none or HS256", async () => {
    const noneToken = signToken({
      header: { alg: "none", typ: "JWT" },
      payload: payload(),
      signatureOverride: Buffer.alloc(1),
    });
    await rejects(noneToken, "alg_not_allowed");
    const hsToken = signToken({
      header: { alg: "HS256", typ: "JWT" },
      payload: payload(),
      signatureOverride: hmacSignForTest("public-looking-secret", Buffer.from("header.payload")),
    });
    await rejects(hsToken, "alg_not_allowed");
  });

  it("verifies ES256 tokens with the allowlisted key type", async () => {
    const token = signToken({
      header: { alg: "ES256", typ: "JWT", kid: "ec-1" },
      payload: payload(),
      privateKey: ec.privateKey,
      alg: "ES256",
    });
    await expect(
      verifyIdTokenWithJwks({ idToken: token, expectation, loadJwks: loader([ecJwk]) }),
    ).resolves.toMatchObject({ email: "person@example.com" });
  });

  it("refetches JWKS once when the kid rotated", async () => {
    let calls = 0;
    const rotated = jwk(rsa, "rsa-2", "RS256");
    const token = rsaToken({}, { kid: "rsa-2" });
    const result = await verifyIdTokenWithJwks({
      idToken: token,
      expectation,
      loadJwks: async () => {
        calls += 1;
        return { keys: calls === 1 ? [rsaJwk] : [rotated] } as unknown as JwksDocument;
      },
    });
    expect(calls).toBe(2);
    expect(result.subject).toBe("subject-1");
  });

  it("rejects a tampered signature and an unverified email", async () => {
    const token = rsaToken();
    const [h, p] = token.split(".");
    const tampered = `${h}.${p}.${Buffer.alloc(256, 7).toString("base64url")}`;
    await rejects(tampered, "signature_invalid");
    await rejects(rsaToken({ email_verified: false }), "email_not_verified");
  });

  it("rejects malformed tokens before any signature work", async () => {
    let caught: unknown;
    try {
      decodeJwt("not-a-jwt");
    } catch (error) {
      caught = error;
    }
    expect((caught as { details?: { reason?: string } }).details?.reason).toBe("malformed_token");
  });
});

describe("domain claims and enforcement", () => {
  it("requires both the allowed list and a verified org claim", () => {
    const claims = {
      "example.com": { verified: true, method: "dns_txt", tokenHash: "a".repeat(64), verifiedAtMs: NOW },
    };
    expect(
      assertEmailDomainAllowed({ email: "person@example.com", allowedDomains: ["example.com"], domainClaims: claims }),
    ).toBe("example.com");
    let mismatch: unknown;
    try {
      assertEmailDomainAllowed({ email: "person@other.com", allowedDomains: ["example.com"], domainClaims: claims });
    } catch (error) {
      mismatch = error;
    }
    expect((mismatch as { details?: { reason?: string } }).details?.reason).toBe("domain_mismatch");
    let unverified: unknown;
    try {
      assertEmailDomainAllowed({ email: "person@example.com", allowedDomains: ["example.com"], domainClaims: {} });
    } catch (error) {
      unverified = error;
    }
    expect((unverified as { details?: { reason?: string } }).details?.reason).toBe("domain_not_claimed");
    expect(emailDomain("bad")).toBeNull();
  });

  it("refuses password auth only for enforced domains", () => {
    const configs = [
      { orgId: "org-1", allowedDomains: ["example.com"], enforced: true, orgSlug: "acme" },
      { orgId: "org-2", allowedDomains: ["other.com"], enforced: false, orgSlug: "beta" },
    ];
    expect(passwordRefusalForDomain("example.com", configs)).toEqual({
      allowed: false,
      orgSlug: "acme",
      reason: "sso_enforced",
    });
    expect(passwordRefusalForDomain("other.com", configs)).toEqual({ allowed: true });
    expect(passwordRefusalForDomain(null, configs)).toEqual({ allowed: true });
  });

  it("keeps client secrets out of Firestore-bound config and derives stable state ids", () => {
    expect(() => assertNoTokenMaterial({ clientSecret: "shhh-very-secret" })).toThrow();
    expect(() =>
      assertNoTokenMaterial({ secretRef: "projects/p/secrets/sso/versions/1", clientId: "client" }),
    ).not.toThrow();
    expect(ssoStateDocumentId("state-1")).toBe(ssoStateDocumentId("state-1"));
    expect(ssoStateDocumentId("state-1")).not.toBe(ssoStateDocumentId("state-2"));
    expect(ssoNonceHash("n")).toBe(ssoNonceHash("n"));
  });
});
