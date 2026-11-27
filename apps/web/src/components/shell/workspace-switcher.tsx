"use client";

import { useState } from "react";
import { Building2 } from "lucide-react";
import { PlusGlyph } from "@/components/glyphs";
import { Menu } from "@/components/ui/menu";
import { Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { PLAN_CATALOG } from "@/lib/domain/entitlements";
import { PLAN_IDS, type PlanId } from "@/lib/domain/schemas/billing";
import { useActiveWorkspace, useShellStore } from "@/stores/shell-store";
import { useMounted } from "@/lib/hooks/use-mounted";
import { toast } from "@/stores/toast-store";

export function WorkspaceSwitcher() {
  const mounted = useMounted();
  const workspace = useActiveWorkspace();
  const workspaces = useShellStore((state) => state.workspaces);
  const setActiveWorkspace = useShellStore((state) => state.setActiveWorkspace);
  const createWorkspace = useShellStore((state) => state.createWorkspace);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [name, setName] = useState("");
  const [planId, setPlanId] = useState<PlanId>("starter");
  const [error, setError] = useState<string | null>(null);

  const submit = () => {
    const trimmed = name.trim();
    if (trimmed.length < 2) {
      setError("Workspace name must be at least 2 characters.");
      return;
    }
    createWorkspace(trimmed, planId);
    toast.success("Workspace created", `${trimmed} is now active on this device.`);
    setDialogOpen(false);
    setName("");
    setPlanId("starter");
    setError(null);
  };

  return (
    <>
      <Menu
        ariaLabel="Workspaces"
        triggerLabel={`Switch workspace — ${mounted ? workspace.name : "Personal workspace"}`}
        align="start"
        className="w-full max-w-64"
        panelClassName="w-72"
        trigger={
          <>
            <span
              aria-hidden="true"
              className="flex size-7 shrink-0 items-center justify-center rounded-sm border border-line bg-surface-secondary text-ink-muted"
            >
              <Building2 className="size-4" />
            </span>
            <span className="flex min-w-0 flex-col items-start">
              <span className="max-w-[9.5rem] truncate text-label font-medium text-ink">
                {mounted ? workspace.name : "Personal workspace"}
              </span>
              <span className="text-[11px] text-ink-muted">
                {PLAN_CATALOG.get(mounted ? workspace.planId : "starter")?.displayName ?? "Starter"} plan
              </span>
            </span>
          </>
        }
        items={[
          ...workspaces.map((candidate) => ({
            id: candidate.id,
            label: candidate.name,
            description: `${PLAN_CATALOG.get(candidate.planId)?.displayName ?? candidate.planId} · ${candidate.role}`,
            checked: candidate.id === workspace.id,
            onSelect: () => setActiveWorkspace(candidate.id),
            icon: <Building2 aria-hidden="true" className="size-4" />,
          })),
          {
            id: "__create",
            label: "Create workspace",
            description: "Locally on this device",
            onSelect: () => setDialogOpen(true),
            icon: <PlusGlyph size={16} />,
          },
        ]}
      />

      <Dialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        title="Create workspace"
        description="Workspaces created here are stored on this device until cloud sync is configured."
        size="sm"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setDialogOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" onClick={submit}>
              Create
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Input
            label="Workspace name"
            value={name}
            onChange={(event) => setName(event.currentTarget.value)}
            {...(error === null ? {} : { error })}
            placeholder="Northwind Research"
            maxLength={80}
          />
          <Select
            label="Plan"
            value={planId}
            onChange={(event) => setPlanId(event.currentTarget.value as PlanId)}
            options={PLAN_IDS.map((id) => ({ value: id, label: PLAN_CATALOG.get(id)?.displayName ?? id }))}
            hint="Plan determines entitlements; billing is not connected in this phase."
          />
          <div className="flex items-center gap-2">
            <Badge tone="neutral" size="sm">
              Local only
            </Badge>
            <span className="text-caption text-ink-muted">
              No server call is made when creating this workspace.
            </span>
          </div>
        </div>
      </Dialog>
    </>
  );
}
