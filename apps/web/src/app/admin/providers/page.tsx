"use client";

import { AdminShell } from "@/components/admin/surfaces";
import { AdminConfiguration } from "@/components/admin/operations";

export default function AdminProvidersRoute() {
  return (
    <AdminShell>
      <AdminConfiguration focus="providers" />
    </AdminShell>
  );
}
