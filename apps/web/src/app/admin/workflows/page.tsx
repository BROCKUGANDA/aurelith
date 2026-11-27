"use client";

import { AdminShell } from "@/components/admin/surfaces";
import { AdminCollectionTable } from "@/components/admin/admin-collection-table";

export default function AdminWorkflowsRoute() {
  return (
    <AdminShell>
      <AdminCollectionTable
        collectionPath="workflows"
        title="Workflows"
        description="Published and draft workflow definitions across every tenant."
        columns={[
          { key: "name", label: "Name" },
          { key: "orgId", label: "Organization" },
          { key: "status", label: "Status" },
          { key: "publishedVersion", label: "Version" },
          { key: "updatedAt", label: "Updated" },
        ]}
      />
    </AdminShell>
  );
}
