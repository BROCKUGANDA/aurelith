import type { CloudDocumentRecord } from "@/lib/data/repositories/knowledge";
import type { CloudDocumentStatus } from "@/lib/data/schemas";

/**
 * Cross-collection document index.
 *
 * Kind is derived from the stored MIME type — the document record has no `kind`
 * field, so inventing one would be a second source of truth. Status values are
 * the ones the backend writes (uploaded, processing, indexed, metadata_only,
 * entitlement_limited, failed).
 */
export const DOCUMENT_KINDS = ["pdf", "docx", "xlsx", "txt", "md", "csv", "image", "video", "other"] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

export const KIND_LABEL: Readonly<Record<DocumentKind, string>> = {
  pdf: "PDF",
  docx: "DOCX",
  xlsx: "XLSX",
  txt: "Text",
  md: "Markdown",
  csv: "CSV",
  image: "Image",
  video: "Video",
  other: "Other",
};

const KIND_BY_MIME: Readonly<Record<string, DocumentKind>> = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "text/plain": "txt",
  "text/markdown": "md",
  "text/csv": "csv",
  "image/png": "image",
  "image/jpeg": "image",
  "image/webp": "image",
  "video/mp4": "video",
  "video/webm": "video",
};

export function kindOf(mimeType: string): DocumentKind {
  const direct = KIND_BY_MIME[mimeType.toLowerCase()];
  if (direct !== undefined) return direct;
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("video/")) return "video";
  return "other";
}

export const DOCUMENT_INDEX_STATUSES: readonly CloudDocumentStatus[] = [
  "uploaded",
  "processing",
  "indexed",
  "metadata_only",
  "entitlement_limited",
  "failed",
];

export interface DocumentIndexFilters {
  readonly kind: DocumentKind | null;
  readonly status: CloudDocumentStatus | null;
  readonly collectionId: string | null;
}

export const EMPTY_DOCUMENT_FILTERS: DocumentIndexFilters = {
  kind: null,
  status: null,
  collectionId: null,
};

export function isDocumentKind(value: string): value is DocumentKind {
  return (DOCUMENT_KINDS as readonly string[]).includes(value);
}

export function isDocumentStatus(value: string): value is CloudDocumentStatus {
  return (DOCUMENT_INDEX_STATUSES as readonly string[]).includes(value);
}

/** Unknown values are dropped, never coerced into a different filter. */
export function parseDocumentFilters(params: URLSearchParams): DocumentIndexFilters {
  const kind = params.get("kind");
  const status = params.get("status");
  const collectionId = params.get("collection");
  return {
    kind: kind !== null && isDocumentKind(kind) ? kind : null,
    status: status !== null && isDocumentStatus(status) ? status : null,
    collectionId: collectionId !== null && collectionId.length > 0 ? collectionId : null,
  };
}

export function serialiseDocumentFilters(filters: DocumentIndexFilters): string {
  const params = new URLSearchParams();
  if (filters.kind !== null) params.set("kind", filters.kind);
  if (filters.status !== null) params.set("status", filters.status);
  if (filters.collectionId !== null) params.set("collection", filters.collectionId);
  const value = params.toString();
  return value.length === 0 ? "" : `?${value}`;
}

export function matchesDocumentFilters(document: CloudDocumentRecord, filters: DocumentIndexFilters): boolean {
  if (filters.kind !== null && kindOf(document.mimeType) !== filters.kind) return false;
  if (filters.status !== null && document.status !== filters.status) return false;
  if (filters.collectionId !== null && document.collectionId !== filters.collectionId) return false;
  return true;
}

export function filterDocuments(
  documents: readonly CloudDocumentRecord[],
  filters: DocumentIndexFilters,
): readonly CloudDocumentRecord[] {
  return documents.filter((document) => matchesDocumentFilters(document, filters));
}
