"use client";

import { AdminShell } from "@/components/admin/surfaces";
import { AdminCollectionTable } from "@/components/admin/admin-collection-table";

export default function AdminIntegrationsRoute() {
  return (
    <AdminShell>
      <AdminCollectionTable
        collectionPath="integrations"
        title="Integrations"
        description="Tenant connector configuration and health. Secret references are never rendered as credentials."
        columns={[
          { key: "providerId", label: "Provider" },
          { key: "orgId", label: "Organization" },
          { key: "status", label: "Status" },
          { key: "lastSuccessAt", label: "Last success" },
          { key: "updatedAt", label: "Updated" },
        ]}
      />
    </AdminShell>
  );
}
