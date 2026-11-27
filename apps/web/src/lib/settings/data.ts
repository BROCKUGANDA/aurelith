"use client";

import { callFunction } from "@/lib/firebase/functions";
import { doc, getDoc } from "firebase/firestore";
import { z } from "zod";
import { getFirestoreDb } from "@/lib/firebase/firestore";
import { mapFirestoreError } from "@/lib/data/firestore-map";

/**
 * Account export and deletion, mirrored from `functions/src/privacy/*`.
 *
 * Export: `requestAccountExport` creates a task at `users/{uid}/export_tasks/{taskId}`
 * and answers `{ taskId, status: "queued" }`. The worker writes a 15-minute signed
 * URL into that task document and the purge job deletes completed exports after
 * 24 hours. The owner can read the task through Firestore rules and poll delivery.
 *
 * Deletion: `requestAccountDeletion` sets `status: "pendingDeletion"`, revokes
 * refresh tokens best-effort and returns the scheduled date 30 days out. There is
 * no cancel callable anywhere in `functions/src/privacy`.
 */
export const ACCOUNT_DELETION_GRACE_DAYS = 30;
export const EXPORT_URL_TTL_MS = 15 * 60 * 1000;
export const EXPORT_RETENTION_MS = 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export function deletionScheduledAtMs(nowMs: number, graceDays = ACCOUNT_DELETION_GRACE_DAYS): number {
  return nowMs + graceDays * DAY_MS;
}

/** UTC calendar date of the hard-delete run; the sweep itself runs daily at 04:30. */
export function formatDeletionDate(nowMs: number, graceDays = ACCOUNT_DELETION_GRACE_DAYS): string {
  return new Date(deletionScheduledAtMs(nowMs, graceDays)).toISOString().slice(0, 10);
}

export interface ExportRequestResult {
  readonly taskId: string;
  readonly status: "queued";
}
const exportTaskSchema = z.object({
  status: z.enum(["queued", "processing", "completed", "failed"]),
  path: z.string().optional(),
  bytes: z.number().int().nonnegative().optional(),
  downloadUrl: z.string().url().nullable().optional(),
  downloadUrlExpiresAtMs: z.number().int().nonnegative().nullable().optional(),
  errorCode: z.string().optional(),
}).passthrough();

export type AccountExportTask = z.infer<typeof exportTaskSchema>;

export async function getAccountExportTask(uid: string, taskId: string): Promise<AccountExportTask> {
  try {
    const snap = await getDoc(doc(getFirestoreDb(), "users", uid, "export_tasks", taskId));
    if (!snap.exists()) throw new Error("export task missing");
    const parsed = exportTaskSchema.safeParse(snap.data());
    if (!parsed.success) throw new Error("export task shape invalid");
    return parsed.data;
  } catch (error) {
    throw mapFirestoreError(error, `settings.export.${taskId}`);
  }
}

export interface DeletionRequestResult {
  readonly uid: string;
  readonly status: "pendingDeletion";
  readonly deletionScheduledAtMs: number;
  readonly tokensRevoked: boolean;
}

export async function requestAccountExport(): Promise<ExportRequestResult> {
  return callFunction<Record<string, never>, ExportRequestResult>("requestAccountExport", {});
}

export async function requestAccountDeletion(): Promise<DeletionRequestResult> {
  return callFunction<Record<string, never>, DeletionRequestResult>("requestAccountDeletion", {});
}

export interface InventoryRow {
  readonly category: string;
  readonly where: string;
  readonly note: string;
}

/** What actually exists, read from the collection list in DATABASE.md and the rules. */
export const DATA_INVENTORY: readonly InventoryRow[] = [
  {
    category: "Profile",
    where: "users/{uid}",
    note: "Display name, locale, time zone, theme, default model, device tokens, status.",
  },
  {
    category: "Conversations and messages",
    where: "conversations/{id}, conversations/{id}/messages",
    note: "Server copy exists; the local copy is IndexedDB and is cleared from Settings → Memory.",
  },
  {
    category: "Documents and collections",
    where: "documents/{id}, collections/{id}, knowledge_chunks/{chunkId}, Cloud Storage orgs/{orgId}/documents",
    note: "Extracted text is chunked; the original file stays in Storage until deleted.",
  },
  {
    category: "Agents and runs",
    where: "agents/{id}, agent_versions/{id}, agent_runs/{id}",
    note: "Definitions, versions and run records including approvals.",
  },
  {
    category: "Workflows and runs",
    where: "workflows/{id}, workflow_versions/{id}, workflow_runs/{id}",
    note: "Draft shell, immutable published versions and run records.",
  },
  {
    category: "Notifications",
    where: "notifications/{id}",
    note: "Per-user; the security category always delivers in-app.",
  },
  {
    category: "Usage",
    where: "usage_events/{id} and the usageCounters map field",
    note: "Append-only ledger plus per-period counters; there is no usage subcollection.",
  },
  {
    category: "Audit",
    where: "audit_events/{id}",
    note: "Hash-chained per scope; retained 400 days under a global cutoff.",
  },
  {
    category: "Voice",
    where: "voice_consents/{uid}, orgs/{orgId}/voice/*",
    note: "Consent decisions and audio artefacts; the retention sweep deletes audio.",
  },
  {
    category: "Billing",
    where: "payment_intents, subscriptions, invoices, entitlements",
    note: "Server-written; no client write path.",
  },
];
