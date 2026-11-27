/**
 * Domain claims against the Firestore emulator: claim → verify (DNS / https) →
 * remove, the per-org cap, and the SSO gate that refuses a bare boolean claim.
 * Outbound DNS and HTTP are injected; nothing here touches the network.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { getDb } from "../../src/lib/firebase";
import { sha256Hex } from "../../src/lib/audit";
import { configureSso, setOidcHttpForTests } from "../../src/sso/callables";
import {
  claimDomain,
  removeDomainClaim,
  setDomainVerifierForTests,
  verifyDomainClaim,
} from "../../src/domains/claims";

const ORG = "org-domains";
const ADMIN = "admin-domains";
const DOMAIN = "example.com";
const FULLY_VERIFIED_DOMAIN = "verified.example.com";
const ISSUER = "https://idp.domains-test.example.com";
const NOW = Date.UTC(2026, 0, 15, 12, 0, 0);

const db = () => getDb();

interface WireShape {
  readonly code?: string;
  readonly reason?: string;
  readonly message?: string;
}

/** Structural read of an AurelithError's / HttpsError's wire fields without asserting a shape. */
function wireOf(value: unknown): WireShape {
  if (typeof value !== "object" || value === null) return {};
  const errorDetails =
    "details" in value && typeof value.details === "object" && value.details !== null ? value.details : undefined;
  const detailCode =
    errorDetails !== undefined && "code" in errorDetails && typeof errorDetails.code === "string"
      ? errorDetails.code
      : undefined;
  const topLevelCode = "code" in value && typeof value.code === "string" ? value.code : undefined;
  const code = detailCode ?? topLevelCode;
  const reason =
    errorDetails !== undefined && "reason" in errorDetails && typeof errorDetails.reason === "string"
      ? errorDetails.reason
      : undefined;
  const message =
    errorDetails !== undefined && "message" in errorDetails && typeof errorDetails.message === "string"
      ? errorDetails.message
      : undefined;
  return {
    ...(code === undefined ? {} : { code }),
    ...(reason === undefined ? {} : { reason }),
    ...(message === undefined ? {} : { message }),
  };
}

interface ClaimResult {
  readonly domain: string;
  readonly method: string;
  readonly dnsRecordName: string;
  readonly dnsRecordValue: string;
  readonly httpsUrl: string;
  readonly verified: boolean;
}

/** Reads one entry of a stored map without asserting the map's shape. */
function recordAt(value: unknown, key: string): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  for (const [name, entry] of Object.entries(value)) {
    if (name !== key) continue;
    return typeof entry === "object" && entry !== null ? Object.fromEntries(Object.entries(entry)) : undefined;
  }
  return undefined;
}

interface VerifyResult {
  readonly verified: boolean;
  readonly method?: string;
  readonly alreadyVerified?: boolean;
  readonly reason?: string;
  readonly verifiedAtMs?: number;
}

function call(data: unknown, uid: string): CallableRequest<unknown> {
  return {
    data,
    auth: { uid, token: { sub: uid, email: `${uid}@example.com`, email_verified: true }, rawToken: "t" },
    rawRequest: { header: () => undefined, ip: "127.0.0.1" },
  } as unknown as CallableRequest<unknown>;
}

async function capture(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  return undefined;
}

async function wipe(): Promise<void> {
  for (const name of ["organizations", "users", "sso_configs", "audit_events", "rate_limits", "entitlements"]) {
    const snap = await db().collection(name).get();
    await Promise.all(snap.docs.map((entry) => db().recursiveDelete(entry.ref)));
  }
}

async function seed(overrides: Record<string, unknown> = {}): Promise<void> {
  const now = new Date(NOW);
  await db().collection("organizations").doc(ORG).set({
    name: "Domains Org",
    slug: "domains-org",
    status: "active",
    ownerUid: ADMIN,
    domainClaims: {},
    usageCounters: {},
    createdAt: now,
    updatedAt: now,
    ...overrides,
  });
  await db().collection("organizations").doc(ORG).collection("memberships").doc(ADMIN).set({
    uid: ADMIN,
    orgId: ORG,
    roleIds: ["org.owner"],
    status: "active",
    createdAt: now,
    updatedAt: now,
  });
  await db().collection("users").doc(ADMIN).set({
    uid: ADMIN,
    email: `${ADMIN}@example.com`,
    status: "active",
    notificationPrefs: {},
    createdAt: now,
    updatedAt: now,
  });
  await db().collection("entitlements").doc("ent-enterprise.sso").set({
    entitlementId: "ent-enterprise.sso",
    key: "enterprise.sso",
    scope: "org",
    orgId: ORG,
    status: "active",
    createdAt: now,
    updatedAt: now,
  });
}

function fullyVerifiedClaim(): Record<string, unknown> {
  return {
    verified: true,
    method: "dns_txt",
    tokenHash: sha256Hex("fixture-token"),
    requestedAtMs: NOW,
    requestedBy: ADMIN,
    verifiedAtMs: NOW + 1_000,
    verifiedBy: ADMIN,
  };
}

const discovery = {
  issuer: ISSUER,
  authorization_endpoint: `${ISSUER}/authorize`,
  token_endpoint: `${ISSUER}/token`,
  jwks_uri: `${ISSUER}/jwks`,
};

function fakeIdp(): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    if (url === `${ISSUER}/.well-known/openid-configuration`) {
      return new Response(JSON.stringify(discovery), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}

beforeAll(() => {
  expect(process.env["FIRESTORE_EMULATOR_HOST"]).toBeDefined();
  setOidcHttpForTests(fakeIdp());
});
beforeEach(async () => {
  await wipe();
  await seed();
  setDomainVerifierForTests(null);
});
afterAll(async () => {
  setOidcHttpForTests(null);
  setDomainVerifierForTests(null);
  await wipe();
});

describe("claimDomain", () => {
  it("writes an unverified, hashed claim and returns both verification records", async () => {
    const result = (await claimDomain.run(call({ orgId: ORG, domain: "Example.COM." }, ADMIN))) as ClaimResult;
    expect(result).toMatchObject({
      domain: DOMAIN,
      method: "dns_txt",
      dnsRecordName: "_aurelith-verification.example.com",
      httpsUrl: "https://example.com/.well-known/aurelith-verification.txt",
      verified: false,
    });
    expect(result.dnsRecordValue).toMatch(/^aurelith-verify=[A-Za-z0-9_-]{43}$/);

    const org = await db().collection("organizations").doc(ORG).get();
    const stored = recordAt(org.get("domainClaims"), DOMAIN);
    expect(stored?.["verified"]).toBe(false);
    expect(stored?.["method"]).toBe("dns_txt");
    expect(stored?.["tokenHash"]).toMatch(/^[0-9a-f]{64}$/);
    expect(stored?.["tokenHash"]).not.toBe(result.dnsRecordValue);
    expect(stored?.["requestedBy"]).toBe(ADMIN);

    const audit = await db().collection("audit_events").where("action", "==", "domain.claim.requested").get();
    expect(audit.empty).toBe(false);
  });

  it("re-claiming a domain rotates the token and clears prior verification", async () => {
    const first = (await claimDomain.run(call({ orgId: ORG, domain: DOMAIN }, ADMIN))) as ClaimResult;
    setDomainVerifierForTests({ resolveTxt: async () => [[first.dnsRecordValue]] });
    expect((await verifyDomainClaim.run(call({ orgId: ORG, domain: DOMAIN }, ADMIN))) as VerifyResult).toMatchObject({
      verified: true,
    });

    const rotated = (await claimDomain.run(call({ orgId: ORG, domain: DOMAIN, method: "https_file" }, ADMIN))) as ClaimResult;
    expect(rotated.dnsRecordValue).not.toBe(first.dnsRecordValue);
    const org = await db().collection("organizations").doc(ORG).get();
    const stored = recordAt(org.get("domainClaims"), DOMAIN);
    expect(stored?.["verified"]).toBe(false);
    expect(stored?.["verifiedAtMs"]).toBeUndefined();
    expect(stored?.["method"]).toBe("https_file");
  });

  it("caps an organization at 10 claims", async () => {
    for (let index = 0; index < 10; index += 1) {
      await claimDomain.run(call({ orgId: ORG, domain: `d${index}.example.com` }, ADMIN));
    }
    const eleventh = await capture(claimDomain.run(call({ orgId: ORG, domain: "eleventh.example.com" }, ADMIN)));
    expect(wireOf(eleventh).code).toBe("DOCUMENT_INVALID");
    expect(wireOf(eleventh).message).toContain("claim limit");

    // Re-claiming an already-claimed domain is still allowed at the cap.
    await expect(claimDomain.run(call({ orgId: ORG, domain: "d0.example.com" }, ADMIN))).resolves.toBeDefined();
  });
});

describe("verifyDomainClaim", () => {
  it("verifies via DNS TXT and records method + verifiedAtMs", async () => {
    const claim = (await claimDomain.run(call({ orgId: ORG, domain: DOMAIN }, ADMIN))) as ClaimResult;
    setDomainVerifierForTests({
      resolveTxt: async (name) => {
        expect(name).toBe("_aurelith-verification.example.com");
        return [[claim.dnsRecordValue]];
      },
    });

    const result = (await verifyDomainClaim.run(call({ orgId: ORG, domain: DOMAIN }, ADMIN))) as VerifyResult;
    expect(result).toMatchObject({ verified: true, method: "dns_txt" });
    expect(typeof result.verifiedAtMs).toBe("number");

    const org = await db().collection("organizations").doc(ORG).get();
    const stored = recordAt(org.get("domainClaims"), DOMAIN);
    expect(stored?.["verified"]).toBe(true);
    expect(stored?.["method"]).toBe("dns_txt");
    expect(stored?.["verifiedAtMs"]).toBe(result.verifiedAtMs);
    expect(stored?.["verifiedBy"]).toBe(ADMIN);

    const again = (await verifyDomainClaim.run(call({ orgId: ORG, domain: DOMAIN }, ADMIN))) as VerifyResult;
    expect(again).toMatchObject({ verified: true, alreadyVerified: true });

    const audit = await db().collection("audit_events").where("action", "==", "domain.claim.verified").get();
    expect(audit.empty).toBe(false);
  });

  it("returns a typed failure and leaves state untouched on a DNS mismatch", async () => {
    await claimDomain.run(call({ orgId: ORG, domain: DOMAIN }, ADMIN));
    setDomainVerifierForTests({ resolveTxt: async () => [["aurelith-verify=wrong"]] });

    const result = (await verifyDomainClaim.run(call({ orgId: ORG, domain: DOMAIN }, ADMIN))) as VerifyResult;
    expect(result).toMatchObject({ verified: false, reason: "dns_record_mismatch" });

    const org = await db().collection("organizations").doc(ORG).get();
    const stored = recordAt(org.get("domainClaims"), DOMAIN);
    expect(stored?.["verified"]).toBe(false);
    expect(stored?.["verifiedAtMs"]).toBeUndefined();
  });

  it("reports dns_lookup_failed when resolution fails", async () => {
    await claimDomain.run(call({ orgId: ORG, domain: DOMAIN }, ADMIN));
    setDomainVerifierForTests({
      resolveTxt: async () => {
        throw new Error("ENOTFOUND");
      },
    });
    const result = (await verifyDomainClaim.run(call({ orgId: ORG, domain: DOMAIN }, ADMIN))) as VerifyResult;
    expect(result).toMatchObject({ verified: false, reason: "dns_lookup_failed" });
  });

  it("verifies via the https well-known file", async () => {
    const claim = (await claimDomain.run(call({ orgId: ORG, domain: DOMAIN, method: "https_file" }, ADMIN))) as ClaimResult;
    const requested: string[] = [];
    setDomainVerifierForTests({
      fetchImpl: (async (input: string | URL | Request) => {
        requested.push(String(input));
        return new Response(claim.dnsRecordValue, { status: 200 });
      }) as typeof fetch,
    });

    const result = (await verifyDomainClaim.run(call({ orgId: ORG, domain: DOMAIN }, ADMIN))) as VerifyResult;
    expect(result).toMatchObject({ verified: true, method: "https_file" });
    expect(requested).toEqual(["https://example.com/.well-known/aurelith-verification.txt"]);
  });

  it("reports https_fetch_failed when the file is missing", async () => {
    await claimDomain.run(call({ orgId: ORG, domain: DOMAIN, method: "https_file" }, ADMIN));
    setDomainVerifierForTests({
      fetchImpl: (async () => new Response("not found", { status: 404 })) as typeof fetch,
    });
    const result = (await verifyDomainClaim.run(call({ orgId: ORG, domain: DOMAIN }, ADMIN))) as VerifyResult;
    expect(result).toMatchObject({ verified: false, reason: "https_fetch_failed" });
  });

  it("refuses to verify a domain that was never claimed", async () => {
    const error = await capture(verifyDomainClaim.run(call({ orgId: ORG, domain: "unclaimed.example.com" }, ADMIN)));
    expect(wireOf(error).code).toBe("DOCUMENT_INVALID");
    expect(wireOf(error).message).toContain("No pending claim");
  });
});

describe("removeDomainClaim", () => {
  it("refuses while the SSO config references the domain, then removes it", async () => {
    const claim = (await claimDomain.run(call({ orgId: ORG, domain: DOMAIN }, ADMIN))) as ClaimResult;
    setDomainVerifierForTests({ resolveTxt: async () => [[claim.dnsRecordValue]] });
    await verifyDomainClaim.run(call({ orgId: ORG, domain: DOMAIN }, ADMIN));
    await db().collection("sso_configs").doc(ORG).set({
      orgId: ORG,
      issuer: ISSUER,
      clientId: "client-1",
      secretRef: "projects/demo/secrets/sso/versions/1",
      allowedDomains: [DOMAIN],
      enforced: true,
    });

    const refused = await capture(removeDomainClaim.run(call({ orgId: ORG, domain: DOMAIN }, ADMIN)));
    expect(wireOf(refused).code).toBe("DOCUMENT_INVALID");
    expect(wireOf(refused).message).toContain("referenced by the SSO configuration");

    await db().collection("sso_configs").doc(ORG).delete();
    const removed = (await removeDomainClaim.run(call({ orgId: ORG, domain: DOMAIN }, ADMIN))) as {
      removed: boolean;
    };
    expect(removed.removed).toBe(true);
    const org = await db().collection("organizations").doc(ORG).get();
    expect(recordAt(org.get("domainClaims"), DOMAIN)).toBeUndefined();
    const audit = await db().collection("audit_events").where("action", "==", "domain.claim.removed").get();
    expect(audit.empty).toBe(false);
  });
});

describe("configureSso domain gate", () => {
  const configurePayload = {
    orgId: ORG,
    issuer: ISSUER,
    clientId: "client-1",
    secretRef: "projects/demo/secrets/sso/versions/1",
    allowedDomains: [DOMAIN],
    enforced: true,
  };

  it("refuses a boolean-only claim (the takeover primitive)", async () => {
    await db().collection("organizations").doc(ORG).update({ domainClaims: { [DOMAIN]: { verified: true } } });
    const error = await capture(configureSso.run(call(configurePayload, ADMIN)));
    expect(wireOf(error).code).toBe("DOCUMENT_INVALID");
    expect(wireOf(error).message).toContain("is not verified for this organization");
  });

  it("refuses a verified claim missing method/verifiedAtMs provenance", async () => {
    const withoutProvenance = fullyVerifiedClaim();
    delete withoutProvenance["method"];
    delete withoutProvenance["verifiedAtMs"];
    await db()
      .collection("organizations")
      .doc(ORG)
      .update({ domainClaims: { [DOMAIN]: withoutProvenance } });
    const error = await capture(configureSso.run(call(configurePayload, ADMIN)));
    expect(wireOf(error).code).toBe("DOCUMENT_INVALID");
    expect(wireOf(error).message).toContain("is not verified for this organization");
  });

  it("accepts a structurally verified claim", async () => {
    await db()
      .collection("organizations")
      .doc(ORG)
      .update({ domainClaims: { [FULLY_VERIFIED_DOMAIN]: fullyVerifiedClaim() } });
    const result = (await configureSso.run(
      call({ ...configurePayload, allowedDomains: [FULLY_VERIFIED_DOMAIN] }, ADMIN),
    )) as { allowedDomains: string[] };
    expect(result.allowedDomains).toEqual([FULLY_VERIFIED_DOMAIN]);
    const sso = await db().collection("sso_configs").doc(ORG).get();
    expect(sso.get("allowedDomains")).toEqual([FULLY_VERIFIED_DOMAIN]);
  });
});
