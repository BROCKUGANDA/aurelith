/**
 * Central query keys.
 *
 * Tenant-scoped keys always start with `org` + orgId, so no cross-tenant cache
 * hit is possible. Two additional roots are explicitly account/platform scoped:
 * `user` (per-uid preferences) and `admin` (platform operations, not tenant
 * data), plus `org-admin` for the org administration surface which is still
 * org-namespaced by its second element.
 *
 * `__tests__/query-keys.contract.test.ts` scans every `queryKey: [...]` literal
 * in `src/**` and fails when it starts with a root outside `QUERY_KEY_ROOTS`.
 */
export const queryKeys = {
  collections: (orgId: string) => ["org", orgId, "knowledge", "collections"] as const,
  documents: (orgId: string, collectionId: string | null) =>
    ["org", orgId, "knowledge", "documents", collectionId ?? "all"] as const,
  document: (orgId: string, documentId: string) =>
    ["org", orgId, "knowledge", "document", documentId] as const,
  chunks: (orgId: string, documentId: string) =>
    ["org", orgId, "knowledge", "chunks", documentId] as const,
  shares: (orgId: string, collectionId: string) =>
    ["org", orgId, "knowledge", "shares", collectionId] as const,
  agents: (orgId: string) => ["org", orgId, "agents"] as const,
  agent: (orgId: string, agentId: string) => ["org", orgId, "agents", agentId] as const,
  runs: (orgId: string) => ["org", orgId, "agentRuns"] as const,
  run: (orgId: string, runId: string) => ["org", orgId, "agentRuns", runId] as const,
  notifications: (orgId: string, uid: string) => ["org", orgId, "notifications", uid] as const,
  usage: (orgId: string, period: string) => ["org", orgId, "usage", period] as const,
  entitlements: (orgId: string) => ["org", orgId, "entitlements"] as const,
  tasks: (orgId: string) => ["org", orgId, "tasks"] as const,
  tasksForProject: (orgId: string, projectId: string) =>
    ["org", orgId, "tasks", projectId] as const,
  projects: (orgId: string) => ["org", orgId, "projects"] as const,
  project: (orgId: string, projectId: string) => ["org", orgId, "project", projectId] as const,
  projectMembers: (orgId: string, projectId: string) =>
    ["org", orgId, "projectMembers", projectId] as const,
  integrations: (orgId: string) => ["org", orgId, "integrations"] as const,
  integrationsHealth: (orgId: string) => ["org", orgId, "integrations", "health"] as const,
  workflows: (orgId: string) => ["org", orgId, "workflows"] as const,
  workflow: (orgId: string, workflowId: string) =>
    ["org", orgId, "workflow", workflowId] as const,
  orgAdmin: (orgId: string, ...rest: readonly unknown[]) =>
    ["org-admin", orgId, ...rest] as const,
  userPreferences: (uid: string) => ["user", uid, "notificationPrefs"] as const,
  activity: (orgId: string) => ["org", orgId, "activity"] as const,
  voices: (orgId: string) => ["org", orgId, "voice", "voices"] as const,
  executions: (orgId: string) => ["org", orgId, "executions"] as const,
  execution: (orgId: string, executionId: string) => ["org", orgId, "execution", executionId] as const,
  models: (orgId: string) => ["org", orgId, "models"] as const,
} as const;

/** Every allowed leading token for a query key. */
export const QUERY_KEY_ROOTS = ["org", "org-admin", "user", "admin"] as const;

/** Current billing period, matching the backend's `currentPeriod()` shape. */
export function currentPeriod(now: Date = new Date()): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Billing keys, also org-scoped. */
export const billingKeys = {
  subscription: (orgId: string) => ["org", orgId, "billing", "subscription"] as const,
  invoices: (orgId: string) => ["org", orgId, "billing", "invoices"] as const,
  entitlements: (orgId: string) => ["org", orgId, "billing", "entitlements"] as const,
  usage: (orgId: string, period: string) => ["org", orgId, "billing", "usage", period] as const,
  reserved: (orgId: string, period: string) => ["org", orgId, "billing", "reserved", period] as const,
} as const;
