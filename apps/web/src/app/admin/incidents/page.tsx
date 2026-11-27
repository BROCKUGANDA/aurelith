"use client";

import { AdminShell } from "@/components/admin/surfaces";
import { AdminIncidents } from "@/components/admin/operations";

export default function AdminIncidentsRoute() {
  return (
    <AdminShell>
      <AdminIncidents />
    </AdminShell>
  );
}
