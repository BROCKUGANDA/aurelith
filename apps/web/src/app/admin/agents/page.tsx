"use client";

import { AdminShell } from "@/components/admin/surfaces";
import { AdminCollectionTable } from "@/components/admin/admin-collection-table";

export default function AdminAgentsRoute() {
  return (
    <AdminShell>
      <AdminCollectionTable
        collectionPath="agents"
        title="Agents"
        description="Platform-wide agent definitions. Execution remains bounded by the orchestration service."
        columns={[
          { key: "name", label: "Name" },
          { key: "orgId", label: "Organization" },
          { key: "status", label: "Status" },
          { key: "createdBy", label: "Creator" },
          { key: "updatedAt", label: "Updated" },
        ]}
      />
    </AdminShell>
  );
}
