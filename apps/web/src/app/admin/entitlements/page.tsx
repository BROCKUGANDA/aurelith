"use client";

import { AdminShell } from "@/components/admin/surfaces";
import { AdminCollectionTable } from "@/components/admin/admin-collection-table";

export default function AdminEntitlementsRoute() {
  return (
    <AdminShell>
      <AdminCollectionTable
        collectionPath="entitlements"
        title="Entitlements"
        description="Server-verified capability grants and revocations across user and organization scopes."
        columns={[
          { key: "key", label: "Capability" },
          { key: "scope", label: "Scope" },
          { key: "orgId", label: "Organization" },
          { key: "status", label: "Status" },
          { key: "expiresAt", label: "Expires" },
        ]}
      />
    </AdminShell>
  );
}
