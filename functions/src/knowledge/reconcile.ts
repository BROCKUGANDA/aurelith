export interface PendingUploadDocument {
  readonly orgId?: string;
  readonly status?: string;
  readonly failureCode?: string;
}

export async function reconcileUploadedObject(input: {
  readonly documentId: string;
  readonly orgId: string;
  readonly storagePath: string;
  readonly document: PendingUploadDocument | null;
  readonly write: (data: Record<string, unknown>) => Promise<void>;
}): Promise<{ readonly status: "pending_metadata" | "ready" }> {
  if (input.document === null) {
    await input.write({
      documentId: input.documentId, orgId: input.orgId, storagePath: input.storagePath,
      status: "uploaded", failureCode: "UPLOAD_PENDING_METADATA", uploadedBy: "system:reconciliation",
      createdAt: new Date(), updatedAt: new Date(),
    });
    return { status: "pending_metadata" };
  }
  if (input.document.orgId !== input.orgId) throw new Error("upload_reconciliation_org_mismatch");
  return { status: "ready" };
}
