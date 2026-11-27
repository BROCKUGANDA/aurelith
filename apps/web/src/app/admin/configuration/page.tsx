"use client";

import { AdminShell } from "@/components/admin/surfaces";
import { AdminConfiguration } from "@/components/admin/operations";

export default function AdminConfigurationRoute() {
  return (
    <AdminShell>
      <AdminConfiguration />
    </AdminShell>
  );
}
