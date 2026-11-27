/**
 * Firestore rules tests.
 *
 * Requires a running Firestore emulator. The supported way to run them is:
 *
 *   npm --prefix functions run test:rules
 *
 * which wraps `vitest` in `firebase emulators:exec` (see package.json). Without
 * the emulator these tests fail at `beforeAll` with a connection error — they
 * must never be reported as passing without it.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  updateDoc,
  where,
} from "firebase/firestore";

const PROJECT_ID = "demo-aurelith";
const RULES_PATH = resolve(__dirname, "../../../firestore.rules");

let testEnv: RulesTestEnvironment;

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: readFileSync(RULES_PATH, "utf8"),
      host: "127.0.0.1",
      port: 8080,
    },
  });
});

afterAll(async () => {
  await testEnv.cleanup();
});

const ORG_A = "org-a";
const ORG_B = "org-b";

const seededTimestamp = () => new Date("2026-01-01T00:00:00.000Z");

beforeEach(async () => {
  await testEnv.clearFirestore();
  const now = seededTimestamp();

  // Seed with rules disabled: this is fixture state, not a client operation.
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();

    await setDoc(doc(db, "organizations", ORG_A), {
      orgId: ORG_A,
      name: "Alpha",
      slug: "alpha-org",
      ownerUid: "owner-1",
      plan: "pro",
      status: "active",
      usageCounters: { "2026-01": { "__total": 42 } },
      createdAt: now,
      updatedAt: now,
    });
    await setDoc(doc(db, "organizations", ORG_B), {
      orgId: ORG_B,
      name: "Beta",
      slug: "beta-org",
      ownerUid: "stranger",
      plan: "starter",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });

    // Every user document must exist: bootstrap creates these server-side, and
    // partial-update rules assume a real prior document.
    for (const uid of ["owner-1", "admin-1", "member-1", "viewer-1", "stranger"]) {
      await setDoc(doc(db, "users", uid), {
        uid,
        email: `${uid}@example.com`,
        emailVerified: true,
        status: "active",
        plan: "free",
        platformAdmin: false,
        entitlements: [],
        usageCounters: {},
        createdAt: now,
        updatedAt: now,
      });
    }

    const memberships: Array<[string, string, string[]]> = [
      [ORG_A, "owner-1", ["org.owner"]],
      [ORG_A, "admin-1", ["org.admin"]],
      [ORG_A, "member-1", ["org.member"]],
      [ORG_A, "viewer-1", ["project.viewer"]],
      // Multi-role fixture: viewer + admin in one membership (union semantics).
      [ORG_A, "dual-1", ["project.viewer", "org.admin"]],
      // Fail-closed fixtures.
      [ORG_A, "empty-1", []],
      [ORG_A, "ghost-1", ["custom.ghost"]],
      [ORG_B, "stranger", ["org.owner"]],
    ];
    for (const [orgId, uid, roleIds] of memberships) {
      await setDoc(doc(db, "organizations", orgId, "memberships", uid), {
        uid,
        orgId,
        roleIds,
        status: "active",
        lastActiveAt: new Date("2026-01-01T00:00:00.000Z"),
        createdAt: now,
        updatedAt: now,
      });
    }
    await setDoc(doc(db, "organizations", ORG_A, "invitations", "invite_abc"), {
      invitationId: "invite_abc",
      orgId: ORG_A,
      email: "invitee@example.com",
      roleIds: ["org.member"],
      tokenHash: "a".repeat(64),
      status: "pending",
      expiresAtMs: now.getTime() + 86_400_000,
      createdAt: now,
      updatedAt: now,
    });

    await setDoc(doc(db, "organizations", ORG_A, "policy", "policy-1"), {
      orgId: ORG_A,
      version: 1,
      rules: [],
      createdBy: "owner-1",
    });

    await setDoc(doc(db, "permissions", "agents.run"), {
      key: "agents.run",
      resource: "agent",
      action: "run",
      description: "Run an agent",
      category: "agents",
    });

    // System roles are code (SYSTEM_ROLES); only custom roles are documents.
    await setDoc(doc(db, "organizations", ORG_A, "roles", "custom.auditor"), {
      orgId: ORG_A,
      key: "custom.auditor",
      name: "Auditor",
      permissionKeys: ["audit.read"],
      system: false,
      createdBy: "owner-1",
    });

    await setDoc(doc(db, "projects", "project-a"), {
      orgId: ORG_A,
      name: "Alpha project",
      status: "active",
      createdBy: "owner-1",
      createdAt: now,
      updatedAt: now,
    });
    await setDoc(doc(db, "projects", "project-b"), {
      orgId: ORG_B,
      name: "Beta project",
      status: "active",
      createdBy: "stranger",
      createdAt: now,
      updatedAt: now,
    });

    await setDoc(doc(db, "conversations", "conv-a"), {
      orgId: ORG_A,
      title: "Alpha chat",
      createdBy: "owner-1",
      createdAt: now,
      updatedAt: now,
    });
    await setDoc(doc(db, "conversations", "conv-a", "messages", "msg-1"), {
      senderId: "owner-1",
      contentType: "text",
      content: "hello",
      createdAt: now,
    });

    await setDoc(doc(db, "agents", "agent-a"), {
      orgId: ORG_A,
      name: "Support agent",
      status: "active",
      createdBy: "owner-1",
      maxSteps: 20,
      createdAt: now,
      updatedAt: now,
    });

    await setDoc(doc(db, "collections", "col-shared"), {
      orgId: ORG_A,
      collectionId: "col-shared",
      name: "Shared read",
      createdBy: "owner-1",
      shares: { "user_shared-user": { kind: "user", access: "view", grantedBy: "owner-1" } },
      createdAt: now,
      updatedAt: now,
    });
    await setDoc(doc(db, "collections", "col-edit"), {
      orgId: ORG_A,
      collectionId: "col-edit",
      name: "Shared edit",
      createdBy: "owner-1",
      shares: { "user_shared-user": { kind: "user", access: "edit", grantedBy: "owner-1" } },
      createdAt: now,
      updatedAt: now,
    });

    await setDoc(doc(db, "collections", "col-team"), {
      orgId: ORG_A,
      collectionId: "col-team",
      name: "Team shared",
      createdBy: "owner-1",
      shares: { team_t1: { kind: "team", access: "view" } },
      createdAt: now,
      updatedAt: now,
    });
    await setDoc(doc(db, "documents", "doc-private"), {
      orgId: ORG_A, collectionId: "col-team", uploadedBy: "owner-1", title: "Private",
    });
    await setDoc(doc(db, "documents", "doc-owned"), {
      orgId: ORG_A, collectionId: "col-team", uploadedBy: "member-1", title: "Owned",
    });
    await setDoc(doc(db, "documents", "doc-shared"), {
      orgId: ORG_A, collectionId: "col-team", uploadedBy: "owner-1", title: "Direct shared",
      shares: { "user_shared-user": { kind: "user", access: "view" } },
    });
    for (const documentId of ["doc-private", "doc-owned", "doc-shared"]) {
      await setDoc(doc(db, "knowledge_chunks", `chunk-${documentId}`), {
        orgId: ORG_A, documentId, collectionId: "col-team", text: "knowledge text", index: 0,
      });
    }

    await setDoc(doc(db, "workflows", "wf-a"), {
      orgId: ORG_A,
      name: "Workflow",
      status: "published",
      draft: { nodes: [], edges: [] },
      createdBy: "owner-1",
      createdAt: now,
      updatedAt: now,
    });

    await setDoc(doc(db, "workflow_versions", "wfv-a"), {
      orgId: ORG_A,
      workflowId: "wf-a",
      version: 1,
      graph: { nodes: [], edges: [] },
      immutable: true,
    });

    await setDoc(doc(db, "users", "owner-1", "export_tasks", "task-1"), {
      taskId: "task-1",
      scope: "account",
      status: "completed",
      path: "users/owner-1/exports/task-1.zip",
      downloadUrl: "https://example.invalid/signed-export",
      downloadUrlExpiresAtMs: now.getTime() + 15 * 60_000,
      completedAtMs: now.getTime(),
    });

    // Execution traces: one personal (orgId null) and one org-scoped.
    await setDoc(doc(db, "inference_executions", "exec-personal"), {
      executionId: "exec-personal",
      uid: "owner-1",
      orgId: null,
      mode: "local",
      provider: "local",
      status: "succeeded",
      startedAtMs: now.getTime(),
      createdAt: now,
      updatedAt: now,
    });
    await setDoc(doc(db, "inference_executions", "exec-org"), {
      executionId: "exec-org",
      uid: "member-1",
      orgId: ORG_A,
      mode: "cloud",
      provider: "firebase-ai-logic",
      status: "RUNNING",
      startedAtMs: now.getTime(),
      createdAt: now,
      updatedAt: now,
    });

    await setDoc(doc(db, "organizations", ORG_A, "roles", "custom.reader"), {
      roleId: "custom.reader",
      key: "custom.reader",
      name: "Reader",
      permissionKeys: ["documents.write"],
      system: false,
    });

    await setDoc(doc(db, "organizations", ORG_A, "roles", "org.owner"), {
      roleId: "org.owner",
      key: "org.owner",
      name: "Owner",
      permissionKeys: ["org.manage"],
      system: true,
    });

    await setDoc(doc(db, "integrations", "int-a"), {
      orgId: ORG_A,
      provider: "slack",
      status: "connected",
      secretRef: "projects/demo/secrets/aurelith-integration-x/versions/1",
      capabilities: ["chat.postMessage"],
      config: {},
      createdAt: now,
      updatedAt: now,
    });
    await setDoc(doc(db, "integration_states", "st-a"), {
      stateId: "st-a",
      uid: "admin-1",
      orgId: ORG_A,
      providerId: "slack",
      expiresAtMs: now.getTime() + 600_000,
    });

    await setDoc(doc(db, "workflow_runs", "wfr-a"), {
      orgId: ORG_A,
      workflowId: "wf-a",
      workflowVersionId: "wfv-a",
      status: "completed",
      nodeStates: {},
      stepCount: 1,
    });

    await setDoc(doc(db, "agent_runs", "run-a"), {
      orgId: ORG_A,
      agentId: "agent-a",
      status: "running",
      phase: "EXECUTING",
      triggeredBy: { type: "user", id: "owner-1" },
      steps: [],
      approvals: [],
      stepCount: 0,
      toolCallCount: 1,
      startedAt: now,
      endedAt: null,
    });

    await setDoc(doc(db, "entitlements", "ent-org-a"), {
      key: "agents.basic",
      scope: "org",
      orgId: ORG_A,
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    await setDoc(doc(db, "entitlements", "ent-user-b"), {
      key: "agents.basic",
      scope: "user",
      uid: "stranger",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });

    await setDoc(doc(db, "payment_intents", "intent-a"), {
      orgId: ORG_A,
      planId: "pro",
      amountMinor: 9900,
      currency: "USD",
      chain: "evm",
      status: "PENDING",
      createdBy: "owner-1",
      createdAt: now,
      updatedAt: now,
      expiresAtMs: now.getTime() + 3_600_000,
    });
    await setDoc(doc(db, "payment_transactions", "tx-a"), {
      orgId: ORG_A,
      intentId: "intent-a",
      chain: "evm",
      txHash: "0xdeadbeef",
      status: "SETTLED",
      settledAtMs: now.getTime(),
    });

    await setDoc(doc(db, "audit_events", "audit-1"), {
      orgId: ORG_A,
      chainScope: ORG_A,
      seq: 1,
      action: "organization.created",
      actorUid: "owner-1",
      actorType: "user",
      hash: "a".repeat(64),
      prevHash: "0".repeat(64),
      createdAt: now,
    });

    await setDoc(doc(db, "usage_events", "use-1"), {
      orgId: ORG_A,
      uid: "member-1",
      scope: "org",
      metric: "inference.tokens",
      quantity: 100,
      period: "2026-01",
    });

    await setDoc(doc(db, "notifications", "notif-1"), {
      uid: "member-1",
      title: "Welcome",
      readAt: null,
      createdAt: now,
    });

    await setDoc(doc(db, "tasks", "task-a"), {
      orgId: ORG_A,
      title: "Review",
      status: "todo",
      assigneeUid: "member-1",
      createdBy: "owner-1",
      createdAt: now,
      updatedAt: now,
    });
  });
});

function unauth() {
  return testEnv.unauthenticatedContext().firestore();
}

function as(uid: string, claims: Record<string, unknown> = {}) {
  return testEnv.authenticatedContext(uid, claims).firestore();
}

const platformAdmin = () => as("platform-1", { platformAdmin: true });

describe("unauthenticated access", () => {
  it("cannot read a user document", async () => {
    await assertFails(getDoc(doc(unauth(), "users", "owner-1")));
  });

  it("cannot read an organization", async () => {
    await assertFails(getDoc(doc(unauth(), "organizations", ORG_A)));
  });

  it("cannot read a project", async () => {
    await assertFails(getDoc(doc(unauth(), "projects", "project-a")));
  });

  it("cannot create its own profile", async () => {
    await assertFails(
      setDoc(doc(unauth(), "users", "ghost"), { uid: "ghost", displayName: "Ghost" }),
    );
  });
});

describe("tenant isolation", () => {
  it("lets a member read their org's project", async () => {
    await assertSucceeds(getDoc(doc(as("member-1"), "projects", "project-a")));
  });

  it("denies a member reading another org's project", async () => {
    await assertFails(getDoc(doc(as("member-1"), "projects", "project-b")));
  });

  it("denies a member reading another org's organization", async () => {
    await assertFails(getDoc(doc(as("member-1"), "organizations", ORG_B)));
  });

  it("denies an outsider any access to the org", async () => {
    const db = as("outsider");
    await assertFails(getDoc(doc(db, "organizations", ORG_A)));
    await assertFails(getDoc(doc(db, "projects", "project-a")));
    await assertFails(getDoc(doc(db, "conversations", "conv-a")));
    await assertFails(getDoc(doc(db, "tasks", "task-a")));
  });

  it("scopes list queries to the caller's org", async () => {
    const db = as("member-1");
    await assertSucceeds(
      getDocs(query(collection(db, "projects"), where("orgId", "==", ORG_A))),
    );
    await assertFails(
      getDocs(query(collection(db, "projects"), where("orgId", "==", ORG_B))),
    );
  });

  it("denies an unconstrained project list", async () => {
    await assertFails(getDocs(collection(as("member-1"), "projects")));
  });
});

describe("role gates", () => {
  it("lets admins rename the org but not re-own it", async () => {
    const db = as("admin-1");
    await assertSucceeds(
      updateDoc(doc(db, "organizations", ORG_A), { name: "Alpha Renamed" }),
    );
    await assertFails(
      updateDoc(doc(db, "organizations", ORG_A), { ownerUid: "admin-1" }),
    );
  });

  it("denies members renaming the org", async () => {
    await assertFails(
      updateDoc(doc(as("member-1"), "organizations", ORG_A), { name: "Hijacked" }),
    );
  });

  it("denies members writing usage counters", async () => {
    await assertFails(
      updateDoc(doc(as("admin-1"), "organizations", ORG_A), {
        usageCounters: { "2026-01": { __total: 0 } },
      }),
    );
  });

  it("routes project mutations through server callables", async () => {
    const payload = {
      orgId: ORG_A,
      name: "New project",
      status: "active",
      createdBy: "member-1",
    };
    await assertFails(addDoc(collection(as("member-1"), "projects"), payload));
    await assertFails(addDoc(collection(as("admin-1"), "projects"), payload));
    await assertFails(
      addDoc(collection(as("viewer-1"), "projects"), {
        ...payload,
        createdBy: "viewer-1",
      }),
    );
  });

  it("ties createdBy to the caller", async () => {
    await assertFails(
      addDoc(collection(as("member-1"), "projects"), {
        orgId: ORG_A,
        name: "Forged",
        status: "active",
        createdBy: "owner-1",
      }),
    );
  });

  it("routes agent and workflow creation through server callables", async () => {
    await assertFails(addDoc(collection(as("member-1"), "agents"), {
      orgId: ORG_A,
      name: "Draft agent",
      status: "draft",
      createdBy: "member-1",
    }));
    await assertFails(addDoc(collection(as("admin-1"), "agents"), {
      orgId: ORG_A,
      name: "Admin agent",
      status: "active",
      createdBy: "admin-1",
    }));
    await assertFails(addDoc(collection(as("admin-1"), "workflows"), {
      orgId: ORG_A,
      name: "Admin workflow",
      status: "draft",
    }));
  });

  it("denies direct project deletion to members and admins", async () => {
    await assertFails(deleteDoc(doc(as("member-1"), "projects", "project-a")));
    await assertFails(deleteDoc(doc(as("admin-1"), "projects", "project-a")));
  });
});

describe("memberships and invitations", () => {
  it("lets a member read their own membership", async () => {
    await assertSucceeds(
      getDoc(doc(as("member-1"), "organizations", ORG_A, "memberships", "member-1")),
    );
  });

  it("lets admins read any membership in their org", async () => {
    await assertSucceeds(
      getDoc(doc(as("admin-1"), "organizations", ORG_A, "memberships", "viewer-1")),
    );
  });

  it("denies self-promotion through the role set", async () => {
    await assertFails(
      updateDoc(doc(as("member-1"), "organizations", ORG_A, "memberships", "member-1"), {
        roleIds: ["org.owner"],
      }),
    );
    // Even an equivalent-but-rewritten set is a role write, not a heartbeat.
    await assertFails(
      updateDoc(doc(as("member-1"), "organizations", ORG_A, "memberships", "member-1"), {
        roleIds: ["org.admin"],
      }),
    );
  });

  it("allows only the throttled lastActiveAt heartbeat", async () => {
    await assertSucceeds(
      updateDoc(doc(as("member-1"), "organizations", ORG_A, "memberships", "member-1"), {
        lastActiveAt: new Date("2026-02-01T00:00:00.000Z"),
      }),
    );
  });

  it("denies admins writing memberships directly", async () => {
    await assertFails(
      setDoc(doc(as("admin-1"), "organizations", ORG_A, "memberships", "new-uid"), {
        uid: "new-uid",
        orgId: ORG_A,
        roleIds: ["org.member"],
        status: "active",
      }),
    );
    await assertFails(
      updateDoc(doc(as("admin-1"), "organizations", ORG_A, "memberships", "viewer-1"), {
        roleIds: ["org.owner"],
      }),
    );
  });

  it("denies every direct custom-role mutation and still allows member reads", async () => {
    await assertFails(
      setDoc(doc(as("owner-1"), "organizations", ORG_A, "roles", "custom.extra"), {
        orgId: ORG_A,
        key: "custom.extra",
        name: "Extra",
        permissionKeys: ["*"],
        system: false,
      }),
    );
    await assertFails(
      updateDoc(doc(as("admin-1"), "organizations", ORG_A, "roles", "custom.auditor"), {
        permissionKeys: ["*"],
      }),
    );
    await assertSucceeds(
      getDoc(doc(as("member-1"), "organizations", ORG_A, "roles", "custom.auditor")),
    );
  });
});

describe("multi-role semantics (D-3)", () => {
  it("grants the union: a viewer+admin member passes an admin gate", async () => {
    // dual-1 has project.viewer AND org.admin; the admin role must win.
    await assertSucceeds(
      updateDoc(doc(as("dual-1"), "organizations", ORG_A), { name: "Renamed by dual" }),
    );
    await assertSucceeds(
      getDoc(doc(as("dual-1"), "organizations", ORG_A, "memberships", "viewer-1")),
    );
  });

  it("denies a member whose role set is empty", async () => {
    const db = as("empty-1");
    await assertFails(getDoc(doc(db, "projects", "project-a")));
    await assertFails(
      addDoc(collection(db, "projects"), {
        orgId: ORG_A,
        name: "Nope",
        status: "active",
        createdBy: "empty-1",
      }),
    );
    // A membership with an invalid (empty) role set cannot even heartbeat.
    await assertFails(
      updateDoc(doc(db, "organizations", ORG_A, "memberships", "empty-1"), {
        lastActiveAt: new Date("2026-02-01T00:00:00.000Z"),
      }),
    );
  });

  it("grants nothing to a member whose only role key is unknown", async () => {
    const db = as("ghost-1");
    // Shape-valid but unknown keys grant no role-gated capability. (Rules cannot
    // check `custom.*` existence; validateRoleIds does that authoritatively.)
    await assertFails(
      updateDoc(doc(db, "organizations", ORG_A), { name: "Ghost rename" }),
    );
    await assertFails(
      addDoc(collection(db, "projects"), {
        orgId: ORG_A,
        name: "Ghost project",
        status: "active",
        createdBy: "ghost-1",
      }),
    );
  });

  it("keeps a viewer read-only even with a custom role present", async () => {
    const db = as("viewer-1");
    await assertSucceeds(getDoc(doc(db, "projects", "project-a")));
    await assertFails(
      addDoc(collection(db, "projects"), {
        orgId: ORG_A,
        name: "Viewer project",
        status: "active",
        createdBy: "viewer-1",
      }),
    );
  });
});

describe("org subcollections required by §6.1", () => {
  it("exposes policy to members but denies every direct mutation", async () => {
    await assertSucceeds(getDoc(doc(as("member-1"), "organizations", ORG_A, "policy", "policy-1")));
    for (const uid of ["member-1", "admin-1", "owner-1"]) {
      await assertFails(
        setDoc(doc(as(uid), "organizations", ORG_A, "policy", "policy-2"), {
          orgId: ORG_A,
          version: 2,
          publishedPolicy: { enabled: true, requireMfa: false },
          createdBy: uid,
        }),
      );
    }
  });
  it("requires MFA for organization content while keeping policy discovery readable", async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), "organizations", ORG_A, "policy", "current"), {
        orgId: ORG_A,
        version: 1,
        publishedVersion: 1,
        publishedPolicy: { enabled: true, requireMfa: true },
      });
    });
    await assertSucceeds(getDoc(doc(as("member-1"), "organizations", ORG_A, "policy", "current")));
    await assertFails(getDoc(doc(as("member-1"), "projects", "project-a")));
    await assertSucceeds(getDoc(doc(
      as("member-1", { firebase: { sign_in_second_factor: "totp" } }),
      "projects",
      "project-a",
    )));
    await assertFails(updateDoc(doc(as("owner-1"), "organizations", ORG_A), { name: "No MFA" }));
  });

  it("hides invitations from plain members and denies all client writes", async () => {
    await assertFails(
      getDoc(doc(as("member-1"), "organizations", ORG_A, "invitations", "invite_abc")),
    );
    await assertSucceeds(
      getDoc(doc(as("admin-1"), "organizations", ORG_A, "invitations", "invite_abc")),
    );
    await assertFails(
      setDoc(doc(as("admin-1"), "organizations", ORG_A, "invitations", "invite_new"), {
        orgId: ORG_A,
        email: "x@example.com",
        roleIds: ["org.member"],
        status: "pending",
      }),
    );
    await assertFails(
      updateDoc(doc(as("admin-1"), "organizations", ORG_A, "invitations", "invite_abc"), {
        status: "accepted",
      }),
    );
  });

  it("exposes the global permission catalog read-only", async () => {
    await assertSucceeds(getDoc(doc(as("member-1"), "permissions", "agents.run")));
    await assertFails(
      setDoc(doc(as("owner-1"), "permissions", "agents.run"), {
        key: "agents.run",
        resource: "agent",
        action: "run",
      }),
    );
  });

  it("gates the platform admin allowlist on the claim", async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), "platformAdmins", "platform-1"), {
        uid: "platform-1",
        enabled: true,
      });
    });
    await assertFails(getDoc(doc(as("owner-1"), "platformAdmins", "platform-1")));
    await assertSucceeds(getDoc(doc(platformAdmin(), "platformAdmins", "platform-1")));
    await assertFails(
      setDoc(doc(platformAdmin(), "platformAdmins", "platform-1"), { enabled: false }),
    );
  });

  it("denies collections with no explicit block", async () => {
    // Anything outside §6.1 inherits the global deny.
    await assertFails(getDoc(doc(as("owner-1"), "secrets", "s1")));
    await assertFails(setDoc(doc(as("owner-1"), "secrets", "s1"), { value: "x" }));
    await assertFails(getDoc(doc(platformAdmin(), "secrets", "s1")));

    // usageCounters is deliberately NOT a collection: the meter lives on the
    // organization document (§3.15). A subcollection path must therefore deny.
    await assertFails(
      getDoc(doc(as("owner-1"), "organizations", ORG_A, "usageCounters", "2026-01")),
    );
    await assertFails(
      setDoc(doc(as("owner-1"), "organizations", ORG_A, "usageCounters", "2026-01"), {
        orgId: ORG_A,
        period: "2026-01",
        metrics: {},
      }),
    );
  });
});

describe("notification preferences", () => {
  it("lets a user write their own valid preferences", async () => {
    await assertSucceeds(
      updateDoc(doc(as("member-1"), "users", "member-1"), {
        notificationPrefs: {
          billing: { inApp: true, email: false, quietHours: { start: "22:00", end: "06:00" } },
          security: { inApp: true },
        },
      }),
    );
  });

  it("denies a malformed shape", async () => {
    const db = as("member-1");
    await assertFails(
      updateDoc(doc(db, "users", "member-1"), {
        notificationPrefs: { billing: { quietHours: { start: "9am", end: "5pm" } } },
      }),
    );
    await assertFails(
      updateDoc(doc(db, "users", "member-1"), {
        notificationPrefs: { marketing: { inApp: true } },
      }),
    );
    await assertFails(
      updateDoc(doc(db, "users", "member-1"), {
        notificationPrefs: { billing: { inApp: "yes" } },
      }),
    );
  });

  it("denies writing another user's preferences", async () => {
    await assertFails(
      updateDoc(doc(as("member-1"), "users", "admin-1"), {
        notificationPrefs: { billing: { inApp: false } },
      }),
    );
  });
});

describe("privileged user fields", () => {
  it("lets a user update presentation fields", async () => {
    await assertSucceeds(
      updateDoc(doc(as("member-1"), "users", "member-1"), {
        displayName: "New Name",
        locale: "fr",
      }),
    );
  });

  it("denies self-granting plan, entitlements or platformAdmin", async () => {
    const db = as("member-1");
    const self = doc(db, "users", "member-1");
    await assertFails(updateDoc(self, { plan: "enterprise" }));
    await assertFails(updateDoc(self, { entitlements: ["*"] }));
    await assertFails(updateDoc(self, { platformAdmin: true }));
    // A *changed* privileged value is the escalation attempt.
    await assertFails(updateDoc(self, { status: "suspended" }));
    await assertFails(updateDoc(self, { usageCounters: { "2026-01": { __total: 0 } } }));
    await assertFails(updateDoc(self, { orgIds: ["org-b"] }));
  });

  it("treats re-writing an identical privileged value as a no-op", async () => {
    // Contract clarification: `request.resource.data` is the merged document and
    // `diff()` reports no change, so this is not an escalation and must not be
    // blocked — blocking it would also break legitimate profile updates.
    await assertSucceeds(
      updateDoc(doc(as("member-1"), "users", "member-1"), {
        status: "active",
        displayName: "Same-Status Update",
      }),
    );
  });

  it("denies reading another user's profile", async () => {
    await assertFails(getDoc(doc(as("member-1"), "users", "owner-1")));
  });

  it("denies creating a profile that already claims privileges or verified identity", async () => {
    await assertFails(
      setDoc(doc(as("new-user"), "users", "new-user"), {
        uid: "new-user",
        plan: "enterprise",
        platformAdmin: true,
      }),
    );
    await assertFails(
      setDoc(doc(as("new-user"), "users", "new-user"), {
        uid: "new-user",
        emailVerified: true,
      }),
    );
    await assertFails(
      setDoc(doc(as("new-user"), "users", "new-user"), {
        uid: "new-user",
        mfa: { enrolled: true },
      }),
    );
  });
});

describe("invalid payloads", () => {
  it("requires a project name", async () => {
    await assertFails(
      addDoc(collection(as("member-1"), "projects"), {
        orgId: ORG_A,
        status: "active",
        createdBy: "member-1",
      }),
    );
  });

  it("requires a string project name", async () => {
    await assertFails(
      addDoc(collection(as("member-1"), "projects"), {
        orgId: ORG_A,
        name: 42,
        status: "active",
        createdBy: "member-1",
      }),
    );
  });

  it("requires a task title", async () => {
    await assertFails(
      addDoc(collection(as("member-1"), "tasks"), {
        orgId: ORG_A,
        status: "todo",
        createdBy: "member-1",
      }),
    );
  });

  it("rejects unknown message content types", async () => {
    await assertFails(
      addDoc(collection(as("member-1"), "conversations", "conv-a", "messages"), {
        senderId: "member-1",
        contentType: "script/injection",
        content: "payload",
      }),
    );
  });

  it("rejects a message attributed to someone else", async () => {
    await assertFails(
      addDoc(collection(as("member-1"), "conversations", "conv-a", "messages"), {
        senderId: "owner-1",
        contentType: "text",
        content: "impersonation",
      }),
    );
  });
});

describe("payment documents", () => {
  it("denies clients creating payment intents", async () => {
    await assertFails(
      addDoc(collection(as("owner-1"), "payment_intents"), {
        orgId: ORG_A,
        planId: "pro",
        amountMinor: 1,
        currency: "USD",
        chain: "evm",
        status: "SETTLED",
        createdBy: "owner-1",
      }),
    );
  });

  it("denies clients writing the ledger", async () => {
    await assertFails(
      setDoc(doc(as("owner-1"), "payment_transactions", "forged"), {
        orgId: ORG_A,
        status: "SETTLED",
        amountMinor: 0,
      }),
    );
  });

  it("lets org admins read intents and ledger entries", async () => {
    await assertSucceeds(getDoc(doc(as("admin-1"), "payment_intents", "intent-a")));
    await assertSucceeds(getDoc(doc(as("admin-1"), "payment_transactions", "tx-a")));
  });

  it("hides intents and ledger entries from plain members", async () => {
    await assertFails(getDoc(doc(as("member-1"), "payment_intents", "intent-a")));
    await assertFails(getDoc(doc(as("member-1"), "payment_transactions", "tx-a")));
  });

  it("denies cross-tenant intent reads", async () => {
    await assertFails(getDoc(doc(as("stranger"), "payment_intents", "intent-a")));
  });

  it("denies clients granting entitlements", async () => {
    await assertFails(
      addDoc(collection(as("owner-1"), "entitlements"), {
        key: "agents.basic",
        scope: "org",
        orgId: ORG_A,
        status: "active",
      }),
    );
  });

  it("lets members read their org's entitlements but not another user's", async () => {
    await assertSucceeds(getDoc(doc(as("viewer-1"), "entitlements", "ent-org-a")));
    await assertSucceeds(getDoc(doc(as("member-1"), "entitlements", "ent-org-a")));
    await assertFails(getDoc(doc(as("member-1"), "entitlements", "ent-user-b")));
    await assertSucceeds(getDoc(doc(as("stranger"), "entitlements", "ent-user-b")));
  });
});

describe("workflows (definitions admin-authored, runs server-only)", () => {
  it("lets members read definitions and runs", async () => {
    await assertSucceeds(getDoc(doc(as("member-1"), "workflows", "wf-a")));
    await assertSucceeds(getDoc(doc(as("member-1"), "workflow_runs", "wfr-a")));
    await assertSucceeds(getDoc(doc(as("member-1"), "workflow_versions", "wfv-a")));
  });

  it("denies cross-tenant reads", async () => {
    await assertFails(getDoc(doc(as("stranger"), "workflows", "wf-a")));
    await assertFails(getDoc(doc(as("stranger"), "workflow_runs", "wfr-a")));
  });

  it("denies every direct definition mutation", async () => {
    for (const uid of ["admin-1", "owner-1", "member-1"]) {
      await assertFails(
        updateDoc(doc(as(uid), "workflows", "wf-a"), { status: "draft" }),
      );
      await assertFails(
        setDoc(doc(as(uid), "workflows", "wf-member"), {
          orgId: ORG_A,
          name: "Member workflow",
        }),
      );
    }
  });

  it("never lets clients write versions or runs", async () => {
    for (const uid of ["admin-1", "owner-1"]) {
      await assertFails(
        setDoc(doc(as(uid), "workflow_versions", "wfv-forged"), {
          orgId: ORG_A,
          workflowId: "wf-a",
          version: 99,
        }),
      );
      await assertFails(
        updateDoc(doc(as(uid), "workflow_runs", "wfr-a"), { status: "failed" }),
      );
      await assertFails(
        setDoc(doc(as(uid), "workflow_runs", "wfr-forged"), {
          orgId: ORG_A,
          workflowId: "wf-a",
          status: "completed",
        }),
      );
    }
  });
});

describe("custom roles", () => {
  it("denies direct role creation, mutation and deletion for every client role", async () => {
    for (const uid of ["admin-1", "owner-1", "member-1"]) {
      await assertFails(
        setDoc(doc(as(uid), "organizations", ORG_A, "roles", "custom.reader"), {
          roleId: "custom.reader",
          key: "custom.reader",
          name: "Reader",
          permissionKeys: ["documents.write"],
          system: false,
        }),
      );
      await assertFails(
        updateDoc(doc(as(uid), "organizations", ORG_A, "roles", "org.owner"), { name: "Renamed" }),
      );
      await assertFails(deleteDoc(doc(as(uid), "organizations", ORG_A, "roles", "custom.reader")));
    }
  });
});

describe("sso (server-only)", () => {
  it("denies every client read and write", async () => {
    for (const uid of ["admin-1", "owner-1", "member-1"]) {
      await assertFails(getDoc(doc(as(uid), "sso_states", "st-1")));
      await assertFails(getDoc(doc(as(uid), "sso_configs", ORG_A)));
      await assertFails(
        setDoc(doc(as(uid), "sso_configs", ORG_A), {
          orgId: ORG_A,
          issuer: "https://idp.example.com",
          clientId: "c",
          allowedDomains: ["example.com"],
          enforced: true,
        }),
      );
      await assertFails(
        setDoc(doc(as(uid), "sso_states", "st-forged"), {
          stateHash: "x",
          orgId: ORG_A,
          expiresAtMs: Date.now() + 600_000,
        }),
      );
    }
  });
});

describe("domain claims (server-written)", () => {
  const forgedClaim = {
    verified: true,
    method: "dns_txt",
    tokenHash: "a".repeat(64),
    requestedAtMs: 1,
    requestedBy: "owner-1",
    verifiedAtMs: 1,
    verifiedBy: "owner-1",
  };
  const forged = { "victim.com": forgedClaim };

  it("denies an owner writing domainClaims", async () => {
    await assertFails(updateDoc(doc(as("owner-1"), "organizations", ORG_A), { domainClaims: forged }));
  });

  it("denies an admin writing domainClaims", async () => {
    await assertFails(updateDoc(doc(as("admin-1"), "organizations", ORG_A), { domainClaims: forged }));
  });

  it("denies an owner deleting domainClaims", async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await updateDoc(doc(context.firestore(), "organizations", ORG_A), { domainClaims: forged });
    });
    await assertFails(updateDoc(doc(as("owner-1"), "organizations", ORG_A), { domainClaims: {} }));
    await assertFails(updateDoc(doc(as("owner-1"), "organizations", ORG_A), { "domainClaims.other.com": forgedClaim }));
  });

  it("still allows an ordinary org update", async () => {
    await assertSucceeds(updateDoc(doc(as("owner-1"), "organizations", ORG_A), { name: "Alpha Owned" }));
    await assertSucceeds(updateDoc(doc(as("admin-1"), "organizations", ORG_A), { seatLimit: 25 }));
  });
});

describe("digest markers (server-only)", () => {
  it("denies reads and writes to every client", async () => {
    for (const uid of ["admin-1", "owner-1", "member-1"]) {
      await assertFails(getDoc(doc(as(uid), "digest_markers", "dgst-1")));
      await assertFails(
        setDoc(doc(as(uid), "digest_markers", "dgst-forged"), {
          markerId: "dgst-forged",
          uid,
          data: { total: 1 },
        }),
      );
    }
  });
});

describe("push devices (server-written)", () => {
  it("never lets a client write its own device tokens", async () => {
    await assertFails(
      updateDoc(doc(as("member-1"), "users", "member-1"), {
        devices: [{ token: "client-supplied-token-000000", platform: "web", lastSeenAtMs: Date.now() }],
      }),
    );
  });
});

describe("integrations (admin-read, server-only credentials)", () => {
  it("lets org admins read configuration but not members", async () => {
    await assertSucceeds(getDoc(doc(as("admin-1"), "integrations", "int-a")));
    await assertFails(getDoc(doc(as("member-1"), "integrations", "int-a")));
    await assertFails(getDoc(doc(as("stranger"), "integrations", "int-a")));
  });

  it("denies every direct integration mutation, including credential redirection", async () => {
    await assertFails(
      setDoc(doc(as("admin-1"), "integrations", "int-forged"), {
        orgId: ORG_A,
        provider: "slack",
        status: "connected",
        secretRef: "projects/demo/secrets/forged/versions/1",
        capabilities: [],
        config: {},
      }),
    );
    await assertFails(
      updateDoc(doc(as("admin-1"), "integrations", "int-a"), {
        provider: "http",
        config: { baseUrl: "https://attacker.example" },
        allowedHosts: ["attacker.example"],
      }),
    );
    await assertFails(
      updateDoc(doc(as("admin-1"), "integrations", "int-a"), {
        secretRef: "projects/demo/secrets/forged/versions/9",
      }),
    );
    await assertFails(deleteDoc(doc(as("admin-1"), "integrations", "int-a")));
  });

  it("hides OAuth state and delivery logs from every client", async () => {
    await assertFails(getDoc(doc(as("admin-1"), "integration_states", "st-a")));
    await assertFails(
      setDoc(doc(as("owner-1"), "integration_states", "st-forged"), {
        stateId: "st-forged",
        orgId: ORG_A,
      }),
    );
  });
});

describe("export tasks (owner-read, server-written)", () => {
  it("lets the owner read the task and denies other users", async () => {
    await assertSucceeds(getDoc(doc(as("owner-1"), "users", "owner-1", "export_tasks", "task-1")));
    await assertFails(getDoc(doc(as("member-1"), "users", "owner-1", "export_tasks", "task-1")));
    await assertFails(getDoc(doc(as("stranger"), "users", "owner-1", "export_tasks", "task-1")));
  });

  it("denies every client write, including the owner", async () => {
    await assertFails(
      setDoc(doc(as("owner-1"), "users", "owner-1", "export_tasks", "task-forged"), {
        status: "completed",
        downloadUrl: "https://example.invalid/forged",
      }),
    );
    await assertFails(
      updateDoc(doc(as("owner-1"), "users", "owner-1", "export_tasks", "task-1"), {
        downloadUrl: null,
      }),
    );
    await assertFails(deleteDoc(doc(as("owner-1"), "users", "owner-1", "export_tasks", "task-1")));
  });
});

describe("inference executions (owner read, org admin read)", () => {
  it("lets a user read their own personal execution and nobody else's", async () => {
    await assertSucceeds(getDoc(doc(as("owner-1"), "inference_executions", "exec-personal")));
    await assertFails(getDoc(doc(as("member-1"), "inference_executions", "exec-personal")));
    await assertFails(getDoc(doc(as("stranger"), "inference_executions", "exec-personal")));
  });

  it("keeps org executions admin-only even for their owner and plain members", async () => {
    // The run's owner is a plain member: owning the execution is not read access.
    await assertFails(getDoc(doc(as("member-1"), "inference_executions", "exec-org")));
    await assertSucceeds(getDoc(doc(as("owner-1"), "inference_executions", "exec-org")));
    await assertSucceeds(getDoc(doc(as("admin-1"), "inference_executions", "exec-org")));
    await assertSucceeds(getDoc(doc(platformAdmin(), "inference_executions", "exec-org")));
  });

  it("denies every client write", async () => {
    await assertFails(
      setDoc(doc(as("owner-1"), "inference_executions", "exec-forged"), {
        uid: "owner-1",
        orgId: null,
        status: "succeeded",
      }),
    );
    await assertFails(
      updateDoc(doc(as("admin-1"), "inference_executions", "exec-org"), { status: "failed" }),
    );
  });
});

describe("agent runs (server-only)", () => {
  it("lets org members read the run log", async () => {
    await assertSucceeds(getDoc(doc(as("member-1"), "agent_runs", "run-a")));
  });

  it("denies cross-tenant reads", async () => {
    await assertFails(getDoc(doc(as("stranger"), "agent_runs", "run-a")));
    await assertFails(getDoc(doc(as("outsider"), "agent_runs", "run-a")));
  });

  it("denies client creation, even for an org owner", async () => {
    await assertFails(
      setDoc(doc(as("owner-1"), "agent_runs", "run-forged"), {
        orgId: ORG_A,
        status: "completed",
        steps: [{ index: 0, status: "ok" }],
      }),
    );
  });

  it("denies client updates and deletes, even for platform admins", async () => {
    await assertFails(
      updateDoc(doc(as("owner-1"), "agent_runs", "run-a"), { status: "completed" }),
    );
    await assertFails(
      updateDoc(doc(platformAdmin(), "agent_runs", "run-a"), { status: "completed" }),
    );
    await assertFails(deleteDoc(doc(platformAdmin(), "agent_runs", "run-a")));
  });

  it("stays readable by platform admins across tenants", async () => {
    await assertSucceeds(getDoc(doc(platformAdmin(), "agent_runs", "run-a")));
  });
});

describe("usage events", () => {
  it("denies client writes", async () => {
    await assertFails(
      addDoc(collection(as("member-1"), "usage_events"), {
        orgId: ORG_A,
        metric: "inference.tokens",
        quantity: 1_000_000,
        period: "2026-01",
      }),
    );
  });

  it("lets org admins read, not members", async () => {
    await assertSucceeds(getDoc(doc(as("admin-1"), "usage_events", "use-1")));
    await assertFails(getDoc(doc(as("member-1"), "usage_events", "use-1")));
  });
});

describe("audit log", () => {
  it("is invisible to normal users", async () => {
    await assertFails(getDoc(doc(as("owner-1"), "audit_events", "audit-1")));
  });

  it("is readable by platform admins only", async () => {
    await assertSucceeds(getDoc(doc(platformAdmin(), "audit_events", "audit-1")));
  });

  it("is append-only for everyone", async () => {
    await assertFails(
      setDoc(doc(platformAdmin(), "audit_events", "audit-2"), {
        orgId: ORG_A,
        seq: 2,
        action: "forged",
      }),
    );
    await assertFails(deleteDoc(doc(platformAdmin(), "audit_events", "audit-1")));
  });
});

describe("knowledge direct-read ACL", () => {
  it("denies ordinary members direct document, collection and chunk reads", async () => {
    const db = as("member-1");
    await assertFails(getDoc(doc(db, "documents", "doc-private")));
    await assertFails(getDoc(doc(db, "collections", "col-team")));
    await assertFails(getDoc(doc(db, "knowledge_chunks", "chunk-doc-private")));
    await assertFails(getDocs(query(collection(db, "documents"), where("orgId", "==", ORG_A))));
    await assertFails(getDocs(query(collection(db, "knowledge_chunks"), where("orgId", "==", ORG_A))));
  });

  it("allows narrow org-admin, uploader and direct-user-share reads", async () => {
    await assertSucceeds(getDoc(doc(as("admin-1"), "documents", "doc-private")));
    await assertSucceeds(getDoc(doc(as("admin-1"), "knowledge_chunks", "chunk-doc-private")));
    await assertSucceeds(getDoc(doc(as("member-1"), "documents", "doc-owned")));
    await assertSucceeds(getDoc(doc(as("member-1"), "knowledge_chunks", "chunk-doc-owned")));
    await assertSucceeds(getDoc(doc(as("shared-user"), "collections", "col-shared")));
    await assertSucceeds(getDoc(doc(as("shared-user"), "documents", "doc-shared")));
    await assertSucceeds(getDoc(doc(as("shared-user"), "knowledge_chunks", "chunk-doc-shared")));
  });

  it("never serves team shares through direct client reads", async () => {
    const db = as("member-1");
    await assertFails(getDoc(doc(db, "collections", "col-team")));
    await assertFails(getDoc(doc(db, "documents", "doc-private")));
    await assertFails(getDoc(doc(db, "knowledge_chunks", "chunk-doc-private")));
  });
});

describe("collection shares", () => {
  it("lets a shared viewer read and blocks writes and deletes", async () => {
    await assertSucceeds(getDoc(doc(as("shared-user"), "collections", "col-shared")));
    await assertFails(
      updateDoc(doc(as("shared-user"), "collections", "col-shared"), { name: "Renamed" }),
    );
    await assertFails(deleteDoc(doc(as("shared-user"), "collections", "col-shared")));
  });

  it("lets an edit share write but still not delete", async () => {
    await assertSucceeds(
      updateDoc(doc(as("shared-user"), "collections", "col-edit"), { name: "Renamed by editor" }),
    );
    await assertFails(deleteDoc(doc(as("shared-user"), "collections", "col-edit")));
  });

  it("never lets a share holder rewrite the shares map", async () => {
    await assertFails(
      updateDoc(doc(as("shared-user"), "collections", "col-edit"), {
        shares: { "user_shared-user": { kind: "user", access: "edit", grantedBy: "self" } },
      }),
    );
  });

  it("loses access immediately when the share is removed", async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const ref = doc(context.firestore(), "collections", "col-shared");
      await updateDoc(ref, { shares: {} });
    });
    await assertFails(getDoc(doc(as("shared-user"), "collections", "col-shared")));
  });

  it("denies cross-org reads through shares", async () => {
    await assertFails(getDoc(doc(as("shared-user"), "projects", "project-a")));
    await assertSucceeds(getDoc(doc(as("member-1"), "projects", "project-a")));
  });
});

describe("platform operations collections", () => {
  it("hides incidents and tombstones from tenants", async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), "platform_incidents", "inc-1"), {
        title: "Outage",
        severity: "major",
        status: "investigating",
        affectedServices: ["intelligence"],
      });
      await setDoc(doc(context.firestore(), "deletion_tombstones", "hash-1"), {
        uidHash: "hash-1",
        deletedAtMs: 1,
      });
    });
    await assertFails(getDoc(doc(as("owner-1"), "platform_incidents", "inc-1")));
    await assertFails(getDoc(doc(as("owner-1"), "deletion_tombstones", "hash-1")));
    await assertSucceeds(getDoc(doc(platformAdmin(), "platform_incidents", "inc-1")));
    await assertSucceeds(getDoc(doc(platformAdmin(), "deletion_tombstones", "hash-1")));
  });

  it("denies every client write to incidents and config", async () => {
    for (const uid of ["owner-1", "platform-1"]) {
      const db = as(uid, uid === "platform-1" ? { platformAdmin: true } : {});
      await assertFails(
        setDoc(doc(db, "platform_incidents", "inc-forged"), {
          title: "x",
          severity: "minor",
          status: "resolved",
        }),
      );
      await assertFails(updateDoc(doc(db, "platform_incidents", "inc-1"), { status: "resolved" }));
    }
    // platform_config is callable-only, even for platform admins.
    await assertFails(getDoc(doc(platformAdmin(), "platform_config", "flags")));
    await assertFails(
      setDoc(doc(platformAdmin(), "platform_config", "flags"), { value: true }),
    );
  });
});

describe("platform admin claims", () => {
  it("reads across tenants using the claim", async () => {
    const db = platformAdmin();
    await assertSucceeds(getDoc(doc(db, "organizations", ORG_A)));
    await assertSucceeds(getDoc(doc(db, "organizations", ORG_B)));
    await assertSucceeds(getDoc(doc(db, "projects", "project-b")));
  });

  it("does not accept a forged Firestore flag instead of the claim", async () => {
    // The user document says platformAdmin, but the token does not.
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), "users", "liar"), {
        uid: "liar",
        platformAdmin: true,
      });
    });
    await assertFails(getDoc(doc(as("liar"), "audit_events", "audit-1")));
  });

  it("still cannot write audit or payment documents", async () => {
    await assertFails(
      setDoc(doc(platformAdmin(), "payment_transactions", "injected"), {
        orgId: ORG_A,
        status: "SETTLED",
      }),
    );
  });
});

describe("notifications", () => {
  it("lets a user read and mark their own notification read", async () => {
    await assertSucceeds(getDoc(doc(as("member-1"), "notifications", "notif-1")));
    await assertSucceeds(
      updateDoc(doc(as("member-1"), "notifications", "notif-1"), { readAt: seededTimestamp() }),
    );
  });

  it("denies reading someone else's notification", async () => {
    await assertFails(getDoc(doc(as("owner-1"), "notifications", "notif-1")));
  });

  it("denies rewriting a notification's content", async () => {
    await assertFails(
      updateDoc(doc(as("member-1"), "notifications", "notif-1"), { title: "Rewritten" }),
    );
  });
});

describe("conversations and tasks", () => {
  it("lets members post messages to their org's conversation", async () => {
    await assertSucceeds(
      addDoc(collection(as("member-1"), "conversations", "conv-a", "messages"), {
        senderId: "member-1",
        contentType: "text",
        content: "hi",
      }),
    );
  });

  it("denies outsiders posting to the conversation", async () => {
    await assertFails(
      addDoc(collection(as("outsider"), "conversations", "conv-a", "messages"), {
        senderId: "outsider",
        contentType: "text",
        content: "hi",
      }),
    );
  });

  it("stops viewers from posting or renaming conversations", async () => {
    await assertFails(
      addDoc(collection(as("viewer-1"), "conversations", "conv-a", "messages"), {
        senderId: "viewer-1",
        contentType: "text",
        content: "should not post",
      }),
    );
    await assertFails(
      updateDoc(doc(as("viewer-1"), "conversations", "conv-a"), { title: "Renamed" }),
    );
  });

  it("is append-only for messages", async () => {
    await assertFails(
      updateDoc(doc(as("member-1"), "conversations", "conv-a", "messages", "msg-1"), {
        content: "edited",
      }),
    );
    await assertFails(
      deleteDoc(doc(as("owner-1"), "conversations", "conv-a", "messages", "msg-1")),
    );
  });

  it("routes task transitions through the guarded server state machine", async () => {
    const db = as("member-1");
    await assertFails(updateDoc(doc(db, "tasks", "task-a"), { status: "done" }));
    await assertFails(updateDoc(doc(db, "tasks", "task-a"), { assigneeUid: "owner-1" }));
    await assertFails(updateDoc(doc(as("admin-1"), "tasks", "task-a"), { status: "done" }));
  });

  it("allows task collaboration reads but never direct subcollection writes", async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, "tasks", "task-a", "comments", "comment-1"), {
        orgId: ORG_A,
        taskId: "task-a",
        body: "Review complete",
        createdBy: "owner-1",
      });
      await setDoc(doc(db, "tasks", "task-a", "attachments", "attachment-1"), {
        orgId: ORG_A,
        taskId: "task-a",
        fileName: "proof.pdf",
      });
    });
    await assertSucceeds(getDoc(doc(as("member-1"), "tasks", "task-a", "comments", "comment-1")));
    await assertSucceeds(getDoc(doc(as("member-1"), "tasks", "task-a", "attachments", "attachment-1")));
    await assertFails(addDoc(collection(as("member-1"), "tasks", "task-a", "comments"), { body: "forged" }));
    await assertFails(deleteDoc(doc(as("admin-1"), "tasks", "task-a", "attachments", "attachment-1")));
  });
});
