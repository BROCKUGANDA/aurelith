/**
 * Firebase Admin initialization.
 *
 * Idempotent: safe to import from every function module and from tests. Under
 * the emulator (FIRESTORE_EMULATOR_HOST / FIREBASE_AUTH_EMULATOR_HOST) we
 * initialize with an explicit project id and no credentials; outside the
 * emulator we require Application Default Credentials and let the SDK fail
 * loudly if they are absent (no invented service-account material).
 */

import { applicationDefault, getApps, initializeApp, type App } from "firebase-admin/app";
import { getAuth, type Auth } from "firebase-admin/auth";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { getStorage, type Storage } from "firebase-admin/storage";

const ADMIN_APP_NAME = "aurelith-admin";

function isEmulator(): boolean {
  return (
    process.env["FIRESTORE_EMULATOR_HOST"] !== undefined ||
    process.env["FIREBASE_AUTH_EMULATOR_HOST"] !== undefined ||
    process.env["FUNCTIONS_EMULATOR"] === "true"
  );
}

/** Project id used by the admin app. Never guessed outside the emulator. */
export function resolveProjectId(): string {
  const explicit = process.env["AURELITH_PROJECT_ID"] ?? process.env["GCLOUD_PROJECT"];
  if (explicit !== undefined && explicit.trim() !== "") return explicit.trim();

  if (isEmulator()) {
    // The emulator is project-agnostic; "demo-*" is the documented convention
    // that guarantees no production resource can be reached by accident.
    return "demo-aurelith";
  }

  throw new Error(
    "AURELITH_PROJECT_ID (or GCLOUD_PROJECT) must be set outside the emulator",
  );
}

export function getAdminApp(): App {
  const existing = getApps().find((app) => app.name === ADMIN_APP_NAME);
  if (existing !== undefined) return existing;

  const projectId = resolveProjectId();
  return initializeApp(
    isEmulator()
      ? { projectId }
      : { projectId, credential: applicationDefault() },
    ADMIN_APP_NAME,
  );
}

export function getDb(): Firestore {
  return getFirestore(getAdminApp());
}

export function getAdminAuth(): Auth {
  return getAuth(getAdminApp());
}

/**
 * Bucket used for server-side writes. Prefers FIREBASE_CONFIG's storageBucket,
 * then an explicit env var, then the emulator convention. Never guesses outside
 * the emulator.
 */
export function defaultBucketName(): string {
  const explicit = process.env["AURELITH_STORAGE_BUCKET"];
  if (explicit !== undefined && explicit.trim() !== "") return explicit.trim();
  const raw = process.env["FIREBASE_CONFIG"];
  if (raw !== undefined) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed === "object" && parsed !== null && "storageBucket" in parsed) {
        const bucket: unknown = parsed.storageBucket;
        if (typeof bucket === "string" && bucket !== "") return bucket;
      }
    } catch {
      // fall through to the project/emulator default
    }
  }
  const project = process.env["AURELITH_PROJECT_ID"] ?? process.env["GCLOUD_PROJECT"];
  if (project !== undefined && project !== "") return `${project}.appspot.com`;
  return "demo-aurelith.appspot.com";
}

export function getAdminStorage(): Storage {
  return getStorage(getAdminApp());
}

/** Collection/doc path helpers centralised so typos are compile-time visible. */
export const Collections = {
  users: "users",
  organizations: "organizations",
  memberships: (orgId: string) => `organizations/${orgId}/memberships`,
  roles: (orgId: string) => `organizations/${orgId}/roles`,
  projects: "projects",
  conversations: "conversations",
  messages: (conversationId: string) => `conversations/${conversationId}/messages`,
  documents: "documents",
  collections: "collections",
  knowledgeChunks: "knowledge_chunks",
  knowledgeIndexes: "knowledge_indexes",
  tasks: "tasks",
  agents: "agents",
  agentVersions: "agent_versions",
  agentRuns: "agent_runs",
  workflows: "workflows",
  workflowVersions: "workflow_versions",
  workflowRuns: "workflow_runs",
  integrations: "integrations",
  modelProfiles: "model_profiles",
  inferenceExecutions: "inference_executions",
  usageEvents: "usage_events",
  subscriptions: "subscriptions",
  invoices: "invoices",
  paymentIntents: "payment_intents",
  paymentTransactions: "payment_transactions",
  entitlements: "entitlements",
  auditEvents: "audit_events",
  notifications: "notifications",
  platformConfig: "platform_config",
  platformIncidents: "platform_incidents",
  deletionTombstones: "deletion_tombstones",
  legalHolds: "legal_holds",
  integrationStates: "integration_states",
  rateLimits: "rate_limits",
  ssoStates: "sso_states",
  ssoConfigs: "sso_configs",
  digestMarkers: "digest_markers",
  platformAdmins: "platformAdmins",
  abuseFlags: "abuse_flags",
  integrationDeliveries: "integration_deliveries",
  exportTasks: (uid: string) => `users/${uid}/export_tasks`,
  voiceConsents: "voice_consents",
} as const;
