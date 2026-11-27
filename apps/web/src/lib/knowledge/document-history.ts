"use client";

import { doc, getDoc } from "firebase/firestore";
import { z } from "zod";
import { getFirestoreDb } from "@/lib/firebase/firestore";

const pointerSchema = z.object({ currentVersion: z.number().int().positive().optional(), versionHistory: z.array(z.number().int().positive()).optional() });
export interface DocumentVersionSummary {
  readonly version: number;
  readonly current: boolean;
  readonly chunkCount: number;
  readonly indexedAt: string | null;
}
export async function readDocumentHistory(
  pointer: { currentVersion?: number; versionHistory?: readonly number[] },
  loadVersion?: (version: number) => Promise<{ version: number; chunkCount: number; indexedAt: string | null }>,
): Promise<{ currentVersion: number; versions: readonly DocumentVersionSummary[] }> {
  const versions = [...new Set(pointer.versionHistory ?? [])].sort((left, right) => right - left);
  if (pointer.currentVersion !== undefined && !versions.includes(pointer.currentVersion)) versions.unshift(pointer.currentVersion);
  const currentVersion = pointer.currentVersion ?? versions[0] ?? 1;
  const rows = await Promise.all(versions.map(async (version) => loadVersion === undefined ? { version, chunkCount: 0, indexedAt: null } : loadVersion(version)));
  return { currentVersion, versions: rows.map((row) => ({ ...row, current: row.version === currentVersion })) };
}

export async function loadDocumentHistory(documentId: string) {
  const snap = await getDoc(doc(getFirestoreDb(), "documents", documentId));
  const data = snap.data() ?? {};
  const pointer = pointerSchema.parse(data);
  return readDocumentHistory({
    ...(pointer.currentVersion === undefined ? {} : { currentVersion: pointer.currentVersion }),
    ...(pointer.versionHistory === undefined ? {} : { versionHistory: pointer.versionHistory }),
  }, async (version) => {
    const history = data["versionHistory"];
    const details = data["versionDetails"];
    const detail = typeof details === "object" && details !== null && !Array.isArray(details)
      ? (details as Record<string, unknown>)[String(version)] : undefined;
    const detailRecord = detail as Record<string, unknown>;
    if (typeof detailRecord["chunkCount"] === "number" || typeof detailRecord["indexedAt"] === "string") {
      return {
        version,
        chunkCount: typeof detailRecord["chunkCount"] === "number" ? detailRecord["chunkCount"] : 0,
        indexedAt: typeof detailRecord["indexedAt"] === "string" ? detailRecord["indexedAt"] : null,
      };
    }
    void history;
    return { version, chunkCount: 0, indexedAt: null };
  });
}
