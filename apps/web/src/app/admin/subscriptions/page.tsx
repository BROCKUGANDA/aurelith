"use client";

import { AdminShell } from "@/components/admin/surfaces";
import { AdminCollectionTable } from "@/components/admin/admin-collection-table";

export default function AdminSubscriptionsRoute() {
  return (
    <AdminShell>
      <AdminCollectionTable
        collectionPath="subscriptions"
        title="Subscriptions"
        description="Authoritative subscription lifecycle records from the billing service."
        columns={[
          { key: "orgId", label: "Organization" },
          { key: "planId", label: "Plan" },
          { key: "status", label: "Status" },
          { key: "currentPeriodEndAt", label: "Period end" },
          { key: "updatedAt", label: "Updated" },
        ]}
      />
    </AdminShell>
  );
}
