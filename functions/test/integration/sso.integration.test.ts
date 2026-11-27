/** SSO: config hygiene, state replay/TTL, password refusal, unauthenticated begin. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { getDb } from "../../src/lib/firebase";
import {
  beginSsoLogin,
  checkPasswordAuthAllowed,
  configureSso,
  getSsoConfiguration,
  setOidcHttpForTests,
} from "../../src/sso/callables";
import { consumeSsoState, createSsoState, ssoStateDocumentId } from "../../src/sso/oidc";
import { assertNoTokenMaterial } from "../../src/integrations/types";

const ORG = "org-sso";
const ADMIN = "admin-sso";
const ISSUER = "https://idp.sso-test.example.com";
const NOW = Date.UTC(2026, 0, 15, 12, 0, 0);

const db = () => getDb();

function call(data: unknown, uid: string): CallableRequest<unknown> {
  return {
    data,
    auth: { uid, token: { sub: uid, email: `${uid}@example.com`, email_verified: true }, rawToken: "t" },
    rawRequest: { header: () => undefined, ip: "127.0.0.1" },
  } as unknown as CallableRequest<unknown>;
}

function anonymousCall(data: unknown): CallableRequest<unknown> {
  return { data, rawRequest: { header: () => undefined, ip: "127.0.0.1" } } as unknown as CallableRequest<unknown>;
}

function wireCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("details" in error)) return undefined;
  const details = (error as { details?: Record<string, unknown> }).details;
  return typeof details?.["code"] === "string" ? (details["code"] as string) : undefined;
}

function wireReason(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("details" in error)) return undefined;
  const details = (error as { details?: Record<string, unknown> }).details;
  return typeof details?.["reason"] === "string" ? (details["reason"] as string) : undefined;
}

async function wipe(): Promise<void> {
  for (const name of ["organizations", "users", "sso_configs", "sso_states", "audit_events", "rate_limits", "entitlements"]) {
    const snap = await db().collection(name).get();
    await Promise.all(snap.docs.map((doc) => db().recursiveDelete(doc.ref)));
  }
}

async function seed(): Promise<void> {
  const now = new Date(NOW);
  await db().collection("organizations").doc(ORG).set({
    name: "SSO Org",
    slug: "sso-org",
    status: "active",
    ownerUid: ADMIN,
    domainClaims: {
      "example.com": {
        verified: true,
        method: "dns_txt",
        tokenHash: "a".repeat(64),
        requestedAtMs: NOW,
        requestedBy: ADMIN,
        verifiedAtMs: NOW,
        verifiedBy: ADMIN,
      },
    },
    usageCounters: {},
    createdAt: now,
    updatedAt: now,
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
});
afterAll(async () => {
  setOidcHttpForTests(null);
  await wipe();
});

describe("configureSso", () => {
  it("returns a sanitized configuration view without exposing the secret reference", async () => {
    expect(await getSsoConfiguration.run(call({ orgId: ORG }, ADMIN))).toEqual({ configured: false });
    await configureSso.run(
      call(
        {
          orgId: ORG,
          issuer: ISSUER,
          clientId: "client-1",
          secretRef: "projects/demo/secrets/sso/versions/1",
          allowedDomains: ["example.com"],
          enforced: true,
        },
        ADMIN,
      ),
    );
    const view = await getSsoConfiguration.run(call({ orgId: ORG }, ADMIN));
    expect(view).toMatchObject({
      configured: true,
      issuer: ISSUER,
      clientId: "client-1",
      allowedDomains: ["example.com"],
      enforced: true,
      hasSecretRef: true,
    });
    expect(view).not.toHaveProperty("secretRef");
  });

  it("stores secretRef only, validates verified domains, and audits", async () => {
    const result = (await configureSso.run(
      call(
        {
          orgId: ORG,
          issuer: ISSUER,
          clientId: "client-1",
          secretRef: "projects/demo/secrets/sso/versions/1",
          allowedDomains: ["example.com"],
          enforced: true,
        },
        ADMIN,
      ),
    )) as { enforced: boolean; hasSecretRef: boolean };
    expect(result).toMatchObject({ enforced: true, hasSecretRef: true });

    const doc = await db().collection("sso_configs").doc(ORG).get();
    expect(doc.exists).toBe(true);
    expect(doc.get("secretRef")).toBe("projects/demo/secrets/sso/versions/1");
    expect(doc.get("clientSecret")).toBeUndefined();
    expect(Object.keys(doc.data() ?? {})).not.toContain("clientSecret");
    expect(() => assertNoTokenMaterial(doc.data() ?? {})).not.toThrow();
    const audit = await db().collection("audit_events").where("action", "==", "sso.configured").get();
    expect(audit.empty).toBe(false);
  });

  it("refuses to configure SSO without the enterprise.sso entitlement", async () => {
    await db().collection("entitlements").doc("ent-enterprise.sso").delete();
    let caught: unknown;
    try {
      await configureSso.run(
        call(
          {
            orgId: ORG,
            issuer: ISSUER,
            clientId: "client-1",
            secretRef: "projects/demo/secrets/sso/versions/1",
            allowedDomains: ["example.com"],
            enforced: true,
          },
          ADMIN,
        ),
      );
    } catch (error) {
      caught = error;
    }
    expect(wireCode(caught)).toBe("ENTITLEMENT_DENIED");
  });

  it("refuses domains that are not verified claims", async () => {
    let caught: unknown;
    try {
      await configureSso.run(
        call(
          {
            orgId: ORG,
            issuer: ISSUER,
            clientId: "client-1",
            secretRef: "projects/demo/secrets/sso/versions/1",
            allowedDomains: ["unverified.example"],
            enforced: true,
          },
          ADMIN,
        ),
      );
    } catch (error) {
      caught = error;
    }
    expect(wireCode(caught)).toBe("DOCUMENT_INVALID");
  });
  it("refuses to start a login without the enterprise.sso entitlement", async () => {
    await db().collection("entitlements").doc("ent-enterprise.sso").delete();
    let caught: unknown;
    try {
      await beginSsoLogin.run(
        anonymousCall({ orgSlug: "sso-org", redirectUri: "https://app.example.com/cb" }),
      );
    } catch (error) {
      caught = error;
    }
    expect(wireCode(caught)).toBe("ENTITLEMENT_DENIED");
  });
});

describe("enforced password refusal", () => {
  it("refuses claimed+enforced domains and allows everything else", async () => {
    await configureSso.run(
      call(
        {
          orgId: ORG,
          issuer: ISSUER,
          clientId: "client-1",
          secretRef: "projects/demo/secrets/sso/versions/1",
          allowedDomains: ["example.com"],
          enforced: true,
        },
        ADMIN,
      ),
    );
    const refused = (await checkPasswordAuthAllowed.run(anonymousCall({ email: "person@example.com" }))) as {
      allowed: boolean;
      orgSlug: string;
      reason: string;
    };
    expect(refused).toEqual({ allowed: false, orgSlug: "sso-org", reason: "sso_enforced" });
    expect(await checkPasswordAuthAllowed.run(anonymousCall({ email: "person@other.com" }))).toEqual({ allowed: true });
  });
});

describe("SSO state", () => {
  it("is single-use and expires after 10 minutes", async () => {
    const created = await createSsoState({
      orgId: ORG,
      redirectUri: "https://app.example.com/cb",
      codeVerifier: "verifier",
      nonce: "nonce",
      nowMs: NOW,
    });
    expect(created.expiresAtMs).toBe(NOW + 10 * 60_000);
    const doc = await db().collection("sso_states").doc(ssoStateDocumentId(created.state)).get();
    expect(doc.get("nonce")).toBeUndefined();
    expect(typeof doc.get("nonceHash")).toBe("string");

    const consumed = await consumeSsoState({ state: created.state, nowMs: NOW + 1_000 });
    expect(consumed.orgId).toBe(ORG);
    let replay: unknown;
    try {
      await consumeSsoState({ state: created.state, nowMs: NOW + 2_000 });
    } catch (error) {
      replay = error;
    }
    expect(wireReason(replay)).toBe("state_replayed");

    const stale = await createSsoState({
      orgId: ORG,
      redirectUri: "https://app.example.com/cb",
      codeVerifier: "verifier",
      nonce: "nonce",
      nowMs: NOW - 11 * 60_000,
    });
    let expired: unknown;
    try {
      await consumeSsoState({ state: stale.state, nowMs: NOW });
    } catch (error) {
      expired = error;
    }
    expect(wireReason(expired)).toBe("state_expired");
  });

  it("beginSsoLogin is unauthenticated, uses PKCE S256, and stores no raw nonce", async () => {
    await configureSso.run(
      call(
        {
          orgId: ORG,
          issuer: ISSUER,
          clientId: "client-1",
          secretRef: "projects/demo/secrets/sso/versions/1",
          allowedDomains: ["example.com"],
          enforced: true,
        },
        ADMIN,
      ),
    );
    const begun = (await beginSsoLogin.run(
      anonymousCall({ orgSlug: "sso-org", redirectUri: "https://app.example.com/cb" }),
    )) as { authorizationUrl: string; state: string };
    const url = new URL(begun.authorizationUrl);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")?.length).toBeGreaterThan(20);
    expect(url.searchParams.get("state")).toBe(begun.state);
    const doc = await db().collection("sso_states").doc(ssoStateDocumentId(begun.state)).get();
    expect(doc.get("uid")).toBeNull();
    expect(doc.get("nonce")).toBeUndefined();
  });
});
