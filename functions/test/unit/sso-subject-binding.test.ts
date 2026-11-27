/** SSO subject bindings: an IdP `sub` is the identity, email is an attribute. */
import { describe, expect, it } from "vitest";
import { resolveSsoSubjectBinding, ssoSubjectKey } from "../../src/sso/oidc";

const KEY_A = ssoSubjectKey("subject-a");
const KEY_B = ssoSubjectKey("subject-b");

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

function capture(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("ssoSubjectKey", () => {
  it("is stable, hashed, and never contains the raw subject", () => {
    expect(ssoSubjectKey("subject-a")).toBe(KEY_A);
    expect(KEY_A).toMatch(/^sub_[0-9a-f]{32}$/);
    expect(KEY_A).not.toContain("subject-a");
    expect(KEY_A).not.toBe(KEY_B);
  });
});

describe("resolveSsoSubjectBinding", () => {
  it("binds a new subject to a fresh uid on first login", () => {
    const result = resolveSsoSubjectBinding({
      subjectKey: KEY_A,
      existingUidByEmail: undefined,
      bindings: {},
      newUid: () => "uid-new",
    });
    expect(result).toEqual({ uid: "uid-new", isNewUser: true, recordedBinding: true });
  });

  it("reuses an existing email account when its subject is unbound, and records the binding", () => {
    const result = resolveSsoSubjectBinding({
      subjectKey: KEY_A,
      existingUidByEmail: "uid-email",
      bindings: {},
      newUid: () => "uid-new",
    });
    expect(result).toEqual({ uid: "uid-email", isNewUser: false, recordedBinding: true });
  });

  it("reuses the bound uid on later logins without rewriting the binding", () => {
    const result = resolveSsoSubjectBinding({
      subjectKey: KEY_A,
      existingUidByEmail: "uid-email",
      bindings: { [KEY_A]: "uid-email" },
      newUid: () => "uid-new",
    });
    expect(result).toEqual({ uid: "uid-email", isNewUser: false, recordedBinding: false });
  });

  it("refuses when the email account is bound to a different subject", () => {
    const caught = capture(() =>
      resolveSsoSubjectBinding({
        subjectKey: KEY_B,
        existingUidByEmail: "uid-email",
        bindings: { [KEY_A]: "uid-email" },
        newUid: () => "uid-new",
      }),
    );
    expect(wireOf(caught).reason).toBe("subject_mismatch");
    expect(wireOf(caught).code).toBe("AUTH_DENIED");
  });

  it("refuses when the subject is bound to an account other than the email match", () => {
    const caught = capture(() =>
      resolveSsoSubjectBinding({
        subjectKey: KEY_A,
        existingUidByEmail: "uid-other",
        bindings: { [KEY_A]: "uid-bound" },
        newUid: () => "uid-new",
      }),
    );
    expect(wireOf(caught).reason).toBe("subject_mismatch");
  });

  it("ignores bindings for other subjects when the email is unbound", () => {
    const result = resolveSsoSubjectBinding({
      subjectKey: KEY_B,
      existingUidByEmail: "uid-email",
      bindings: { [KEY_A]: "uid-elsewhere" },
      newUid: () => "uid-new",
    });
    expect(result).toEqual({ uid: "uid-email", isNewUser: false, recordedBinding: true });
  });
});
