"use client";

import { useParams } from "next/navigation";
import { AdminShell, AdminTenantDetail } from "@/components/admin/surfaces";

export default function AdminTenantDetailPage() {
  const params = useParams<{ id: string }>();
  const id = typeof params.id === "string" ? params.id : "";
  return (
    <AdminShell>
      <AdminTenantDetail orgId={id} />
    </AdminShell>
  );
}
