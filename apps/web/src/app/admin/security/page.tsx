"use client";

import { AdminShell } from "@/components/admin/surfaces";
import { AdminCollectionTable } from "@/components/admin/admin-collection-table";

export default function AdminSecurityRoute() {
  return (
    <AdminShell>
      <div className="flex flex-col gap-8">
        <AdminCollectionTable
          collectionPath="platform_incidents"
          title="Security incidents"
          description="Platform incident records with owner, severity and lifecycle state."
          columns={[
            { key: "title", label: "Incident" },
            { key: "severity", label: "Severity" },
            { key: "status", label: "Status" },
            { key: "ownerUid", label: "Owner" },
            { key: "updatedAt", label: "Updated" },
          ]}
        />
        <AdminCollectionTable
          collectionPath="audit_events"
          title="Security audit trail"
          description="Append-only audit records. Payloads are server-sanitized before storage."
          columns={[
            { key: "action", label: "Action" },
            { key: "orgId", label: "Organization" },
            { key: "actorUid", label: "Actor" },
            { key: "createdAt", label: "Created" },
          ]}
        />
      </div>
    </AdminShell>
  );
}
