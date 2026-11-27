"use client";

import { AdminShell, AdminOverview } from "@/components/admin/surfaces";
import { AdminIncidents } from "@/components/admin/operations";

export default function AdminOperationsRoute() {
  return (
    <AdminShell>
      <div className="flex flex-col gap-8">
        <AdminOverview />
        <AdminIncidents />
      </div>
    </AdminShell>
  );
}
