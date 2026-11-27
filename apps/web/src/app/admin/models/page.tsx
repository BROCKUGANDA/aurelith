"use client";

import { AdminShell } from "@/components/admin/surfaces";
import { AdminConfiguration } from "@/components/admin/operations";
import { ModelRegistrySurface } from "@/components/models/model-registry-surface";

export default function AdminModelsRoute() {
  return (
    <AdminShell>
      <div className="flex flex-col gap-6">
        <ModelRegistrySurface />
        <AdminConfiguration focus="models" />
      </div>
    </AdminShell>
  );
}
