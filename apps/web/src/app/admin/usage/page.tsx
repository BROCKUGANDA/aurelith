"use client";

import { AdminOverview } from "@/components/admin/surfaces";
import { AdminShell } from "@/components/admin/surfaces";
import { AdminCollectionTable } from "@/components/admin/admin-collection-table";

export default function AdminUsageRoute() {
  return (
    <AdminShell>
      <div className="flex flex-col gap-8">
        <AdminOverview />
        <AdminCollectionTable
          collectionPath="usage_events"
          title="Usage events"
          description="Metered operational events. Counters and reservations remain server-owned."
          columns={[
            { key: "metric", label: "Metric" },
            { key: "scope", label: "Scope" },
            { key: "orgId", label: "Organization" },
            { key: "units", label: "Units" },
            { key: "createdAt", label: "Created" },
          ]}
        />
      </div>
    </AdminShell>
  );
}
