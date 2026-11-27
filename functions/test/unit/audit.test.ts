import { describe, expect, it } from "vitest";
import {
  GENESIS_HASH,
  auditChainFieldsFor,
  canonicalize,
  computeAuditHash,
  hashSnapshot,
  sha256Hex,
  verifyAuditChain,
  PLATFORM_AUDIT_SCOPE,
  type AuditChainFields,
  type AuditEventInput,
} from "../../src/lib/audit";

const baseInput: AuditEventInput = {
  orgId: "org-a",
  actor: { uid: "u1", type: "user", roleIds: ["org.admin"] },
  action: "organization.member.role_updated",
  targetPath: "organizations/org-a/memberships/u2",
  targetId: "u2",
  before: { roleId: "viewer" },
  after: { roleId: "member" },
  correlationId: "corr-1",
  metadata: { note: "promotion" },
};

describe("canonicalize", () => {
  it("sorts keys so insertion order cannot change a hash", () => {
    expect(canonicalize({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
    expect(canonicalize({ a: 2, b: 1 })).toBe(canonicalize({ b: 1, a: 2 }));
  });

  it("sorts nested objects too", () => {
    expect(canonicalize({ outer: { z: 1, a: [{ y: 2, x: 3 }] } })).toBe(
      '{"outer":{"a":[{"x":3,"y":2}],"z":1}}',
    );
  });

  it("omits undefined and normalises dates and bigints", () => {
    expect(canonicalize({ a: 1, b: undefined })).toBe('{"a":1}');
    expect(canonicalize(new Date(0))).toBe('"1970-01-01T00:00:00.000Z"');
    expect(canonicalize({ amount: 10n })).toBe('{"amount":"10"}');
  });

  it("refuses values that cannot be hashed deterministically", () => {
    expect(() => canonicalize({ n: Number.NaN })).toThrow(TypeError);
    expect(() => canonicalize({ n: Number.POSITIVE_INFINITY })).toThrow(TypeError);
    expect(() => canonicalize({ fn: () => 1 })).toThrow(TypeError);
  });
});

describe("hashSnapshot", () => {
  it("is null for absent snapshots and stable for equal content", () => {
    expect(hashSnapshot(undefined)).toBeNull();
    expect(hashSnapshot({ a: 1, b: 2 })).toBe(hashSnapshot({ b: 2, a: 1 }));
    expect(hashSnapshot({ a: 1 })).not.toBe(hashSnapshot({ a: 2 }));
  });
});

describe("chain construction", () => {
  const fields = (seq: number): AuditChainFields => ({
    seq,
    chainScope: "org-a",
    action: "x.y",
    targetPath: "p",
    actorUid: "u1",
    actorType: "user",
    beforeHash: null,
    afterHash: sha256Hex("after"),
    correlationId: "corr",
    occurredAtIso: "2026-01-01T00:00:00.000Z",
  });

  it("starts from a full-width genesis hash", () => {
    expect(GENESIS_HASH).toHaveLength(64);
    expect(GENESIS_HASH).toMatch(/^0{64}$/);
  });

  it("rejects a malformed previous hash", () => {
    expect(() => computeAuditHash("not-a-hash", fields(1))).toThrow(TypeError);
  });

  it("is deterministic and sensitive to every field", () => {
    const first = computeAuditHash(GENESIS_HASH, fields(1));
    expect(first).toBe(computeAuditHash(GENESIS_HASH, fields(1)));
    expect(first).not.toBe(computeAuditHash(GENESIS_HASH, fields(2)));
    expect(first).not.toBe(
      computeAuditHash(GENESIS_HASH, { ...fields(1), actorUid: "u2" }),
    );
    expect(first).not.toBe(
      computeAuditHash(GENESIS_HASH, { ...fields(1), afterHash: sha256Hex("other") }),
    );
  });

  it("chains: link N is a function of link N-1", () => {
    const h1 = computeAuditHash(GENESIS_HASH, fields(1));
    const h2 = computeAuditHash(h1, fields(2));
    expect(h2).not.toBe(computeAuditHash(GENESIS_HASH, fields(2)));
  });

  it("uses the platform scope when no org is supplied", () => {
    const withoutOrg: AuditEventInput = { ...baseInput, orgId: undefined };
    expect(auditChainFieldsFor(withoutOrg, 1).chainScope).toBe(PLATFORM_AUDIT_SCOPE);
    expect(auditChainFieldsFor(baseInput, 1).chainScope).toBe("org-a");
  });

  it("stores hashes of before/after rather than the content", () => {
    const built = auditChainFieldsFor(baseInput, 1);
    expect(built.beforeHash).toBe(sha256Hex(canonicalize({ roleId: "viewer" })));
    expect(built.afterHash).toBe(sha256Hex(canonicalize({ roleId: "member" })));
    expect(JSON.stringify(built)).not.toContain("viewer");
  });
});

describe("verifyAuditChain", () => {
  function build(count: number): { events: AuditChainFields[]; hashes: string[] } {
    const events: AuditChainFields[] = [];
    const hashes: string[] = [];
    let prev = GENESIS_HASH;
    for (let seq = 1; seq <= count; seq += 1) {
      const fields: AuditChainFields = {
        seq,
        chainScope: "org-a",
        action: `action.${seq}`,
        targetPath: `p/${seq}`,
        actorUid: "u1",
        actorType: "user",
        beforeHash: null,
        afterHash: sha256Hex(`after-${seq}`),
        correlationId: "corr",
        occurredAtIso: `2026-01-0${seq}T00:00:00.000Z`,
      };
      const hash = computeAuditHash(prev, fields);
      events.push(fields);
      hashes.push(hash);
      prev = hash;
    }
    return { events, hashes };
  }

  it("accepts an intact chain", () => {
    const { events, hashes } = build(4);
    expect(verifyAuditChain(events, hashes)).toEqual({ valid: true });
  });

  it("detects a modified middle event", () => {
    const { events, hashes } = build(4);
    const tampered = events.map((event, index) =>
      index === 1 ? { ...event, afterHash: sha256Hex("rewritten") } : event,
    );
    const verdict = verifyAuditChain(tampered, hashes);
    expect(verdict.valid).toBe(false);
    expect(verdict.brokenAtSeq).toBe(2);
  });

  it("detects a deleted link (reordering/truncation)", () => {
    const { events, hashes } = build(4);
    const verdict = verifyAuditChain([events[0]!, events[2]!, events[3]!], [hashes[0]!, hashes[2]!, hashes[3]!]);
    expect(verdict.valid).toBe(false);
    expect(verdict.brokenAtSeq).toBe(3);
  });

  it("detects a forged trailing event", () => {
    const { events, hashes } = build(3);
    const forged = [...events, { ...events[2]!, seq: 4, action: "forged" }];
    const verdict = verifyAuditChain(forged, [...hashes, sha256Hex("anything")]);
    expect(verdict.valid).toBe(false);
    expect(verdict.brokenAtSeq).toBe(4);
  });

  it("requires parallel arrays", () => {
    const { events, hashes } = build(2);
    expect(() => verifyAuditChain(events, hashes.slice(0, 1))).toThrow(TypeError);
  });
});
