"use client";

import { AdminShell } from "@/components/admin/surfaces";
import { AdminCollectionTable } from "@/components/admin/admin-collection-table";

export default function AdminAuditRoute() {
  return (
    <AdminShell>
      <AdminCollectionTable
        collectionPath="audit_events"
        title="Audit records"
        description="Hash-chained administrative and tenant audit events, readable only by platform administrators."
        columns={[
          { key: "action", label: "Action" },
          { key: "orgId", label: "Organization" },
          { key: "actorUid", label: "Actor" },
          { key: "targetPath", label: "Target" },
          { key: "createdAt", label: "Created" },
        ]}
      />
    </AdminShell>
  );
}
