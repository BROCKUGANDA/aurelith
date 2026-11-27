"use client";

import { useState } from "react";
import Link from "next/link";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { ExecutorGlyph, PermissionGlyph, PlusGlyph, ShieldGlyph } from "@/components/glyphs";
import { PageHeader } from "@/components/shell/page-header";
import { WorkspaceRequired } from "@/components/shell/workspace-required";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog } from "@/components/ui/dialog";
import { Input, Textarea } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { IconButton } from "@/components/ui/icon-button";
import { Skeleton } from "@/components/ui/skeleton";
import { toAurelithError } from "@/lib/domain/errors";
import { useAgents, useOrgContext } from "@/lib/data/hooks";
import type { OrgContext } from "@/lib/data/org-context";
import { AurelithError } from "@/lib/domain/errors";
import { createAgent, deleteAgent, setAgentStatus } from "@/lib/data/repositories/agents";
import { TOOL_REQUIREMENTS } from "@/lib/agents/phase-view";
import { toast } from "@/stores/toast-store";
import { formatRelativeTime } from "@/lib/utils/date";

type MemoryScope = "none" | "run" | "conversation" | "project";

export function AgentsSurface() {
  const { context, error: contextError } = useOrgContext();
  const queryClient = useQueryClient();
  const agents = useAgents(context);

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [instructions, setInstructions] = useState("");
  const [memoryScope, setMemoryScope] = useState<MemoryScope>("run");
  const [tools, setTools] = useState<string[]>(["usage.summary"]);
  const [formError, setFormError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null);

  const requireCtx = (): OrgContext => {
    if (context === null) {
      throw new AurelithError("AUTH_DENIED", { context: { reason: "no_org_context" } });
    }
    return context;
  };

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["org", requireCtx().orgId, "agents"] });

  const createMutation = useMutation({
    mutationFn: () =>
      createAgent(requireCtx(), {
        name,
        description,
        instructions,
        toolPermissions: tools,
        memoryScope,
      }),
    onSuccess: async (result) => {
      setCreateOpen(false);
      setName("");
      setDescription("");
      setInstructions("");
      await invalidate();
      toast.success(result.queued ? "Agent queued" : "Draft created", "Status is draft until an admin activates it.");
    },
    onError: (error: unknown) => {
      const normalized = toAurelithError(error);
      setFormError(`${normalized.definition.title}. ${normalized.definition.recovery}`);
    },
  });

  const statusMutation = useMutation({
    mutationFn: (input: { id: string; status: "active" | "disabled" }) =>
      setAgentStatus(requireCtx(), input.id, input.status),
    onSuccess: async (result, variables) => {
      await invalidate();
      toast.success(result.queued ? "Queued" : `Agent ${variables.status}`, "The runtime accepts active agents only.");
    },
    onError: (error: unknown) => {
      const normalized = toAurelithError(error);
      toast.error(normalized.definition.title, normalized.definition.recovery);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteAgent(requireCtx(), id),
    onSuccess: async () => {
      setDeleteTarget(null);
      await invalidate();
      toast.success("Agent deleted");
    },
    onError: (error: unknown) => {
      const normalized = toAurelithError(error);
      toast.error(normalized.definition.title, normalized.definition.recovery);
    },
  });

  if (context === null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Agents" description="Agent definitions and their execution runs." />
        {contextError === null ? <WorkspaceRequired feature="Agents" /> : <ErrorState error={contextError} />}
      </div>
    );
  }

  const ctx = requireCtx();

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Agents"
        description={`${ctx.orgName} · definitions are server records; drafts cannot run and activation is admin-only.`}
        actions={
          <Button
            size="sm"
            onClick={() => setCreateOpen(true)}
            disabled={!ctx.isContributor}
            leadingIcon={<PlusGlyph size={16} />}
          >
            New agent
          </Button>
        }
      />

      <div className="flex flex-wrap items-center gap-2 text-caption text-ink-muted">
        <Badge tone="outline" size="sm">
          {ctx.roleIds.join(", ") || "no role"}
        </Badge>
        <span>
          Approval-gated tools are visible to the operator before a run starts; the server re-checks
          every call.
        </span>
      </div>

      {agents.isLoading ? (
        <div className="grid gap-3 md:grid-cols-2">
          <Skeleton className="h-32" />
          <Skeleton className="h-32" />
        </div>
      ) : agents.error !== null ? (
        <ErrorState error={agents.error} />
      ) : (agents.data?.items.length ?? 0) === 0 ? (
        <Card>
          <CardContent>
            <EmptyState
              icon={<ExecutorGlyph size={20} />}
              title="No agents yet"
              description="Create a draft, choose its tool permissions, then an admin activates it. Only active agents can start runs."
              action={
                <Button size="sm" disabled={!ctx.isContributor} onClick={() => setCreateOpen(true)}>
                  Create the first agent
                </Button>
              }
            />
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {(agents.data?.items ?? []).map((agent) => {
            const config = agent.config as {
              instructions?: unknown;
              toolPermissions?: unknown;
              memoryScope?: unknown;
            };
            const permissions = Array.isArray(config.toolPermissions)
              ? config.toolPermissions.filter((tool): tool is string => typeof tool === "string")
              : [];
            const requiresApproval = permissions.some(
              (tool) => TOOL_REQUIREMENTS.find((entry) => entry.toolId === tool)?.requiresApproval === true,
            );

            return (
              <Card key={agent.id} variant="interactive" className="flex flex-col">
                <CardHeader className="flex-row items-start justify-between gap-2">
                  <div className="flex min-w-0 flex-col gap-1">
                    <Link href={`/app/agents/${agent.id}`} className="text-heading text-ink hover:underline">
                      {agent.name}
                    </Link>
                    <p className="line-clamp-2 text-caption text-ink-muted">
                      {agent.description.length === 0 ? "No description." : agent.description}
                    </p>
                  </div>
                  <StatusBadge status={agent.status} />
                </CardHeader>
                <CardContent className="flex flex-1 flex-col gap-2">
                  <div className="flex flex-wrap gap-1">
                    {permissions.length === 0 ? (
                      <span className="text-[11px] text-ink-muted">No tools granted</span>
                    ) : (
                      permissions.map((tool) => (
                        <Badge key={tool} tone="neutral" size="sm">
                          {tool}
                        </Badge>
                      ))
                    )}
                    {requiresApproval ? (
                      <Badge tone="warning" size="sm">
                        approval required
                      </Badge>
                    ) : null}
                  </div>
                  <p className="text-[11px] text-ink-muted">
                    memory: {typeof config.memoryScope === "string" ? config.memoryScope : "unknown"} ·
                    updated {formatRelativeTime(agent.updatedAt ?? agent.createdAt ?? "")}
                  </p>
                  <div className="mt-auto flex items-center justify-between gap-2 pt-1">
                    <Link
                      href={`/app/agents/${agent.id}`}
                      className="text-caption text-accent-ink underline underline-offset-4"
                    >
                      Open runs
                    </Link>
                    <div className="flex items-center gap-1">
                      {ctx.isAdmin ? (
                        agent.status === "active" ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => statusMutation.mutate({ id: agent.id, status: "disabled" })}
                          >
                            Disable
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => statusMutation.mutate({ id: agent.id, status: "active" })}
                          >
                            Activate
                          </Button>
                        )
                      ) : null}
                      <IconButton
                        label={`Delete ${agent.name}`}
                        size="sm"
                        icon={<Trash2 aria-hidden="true" className="size-4" />}
                        disabled={!ctx.isAdmin}
                        onClick={() => setDeleteTarget({ id: agent.id, name: agent.name })}
                      />
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <Dialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        title="New agent"
        description="Saved as a draft. An admin must activate it before any run can start."
        size="lg"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" loading={createMutation.isPending} onClick={() => createMutation.mutate()}>
              Create draft
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Input
            label="Name"
            required
            value={name}
            onChange={(event) => setName(event.currentTarget.value)}
            {...(formError === null ? {} : { error: formError })}
            maxLength={80}
          />
          <Textarea
            label="Description"
            value={description}
            onChange={(event) => setDescription(event.currentTarget.value)}
            rows={2}
            maxLength={800}
          />
          <Textarea
            label="Instructions"
            required
            value={instructions}
            onChange={(event) => setInstructions(event.currentTarget.value)}
            rows={4}
            maxLength={4_000}
            hint="Stored in the agent config; the server never lets this text widen a tool's permissions."
          />
          <Select
            label="Memory scope"
            value={memoryScope}
            onChange={(event) => setMemoryScope(event.currentTarget.value as MemoryScope)}
            options={[
              { value: "none", label: "None" },
              { value: "run", label: "Per run" },
              { value: "conversation", label: "Per conversation" },
              { value: "project", label: "Project" },
            ]}
          />
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 flex items-center gap-2 text-label font-medium text-ink-secondary">
              <ShieldGlyph size={14} />
              Tool permissions
            </legend>
            {TOOL_REQUIREMENTS.map((tool) => (
              <div key={tool.toolId} className="rounded-sm border border-line p-2">
                <Checkbox
                  label={tool.label}
                  description={tool.summary}
                  checked={tools.includes(tool.toolId)}
                  onChange={() =>
                    setTools((current) =>
                      current.includes(tool.toolId)
                        ? current.filter((entry) => entry !== tool.toolId)
                        : [...current, tool.toolId],
                    )
                  }
                />
                <div className="mt-1 flex flex-wrap gap-1 pl-6">
                  <Badge tone={tool.requiresApproval ? "warning" : "neutral"} size="sm">
                    {tool.requiresApproval ? "requires approval" : "no approval"}
                  </Badge>
                  {tool.entitlement === null ? null : (
                    <Badge tone="outline" size="sm">
                      entitlement: {tool.entitlement}
                    </Badge>
                  )}
                  <Badge tone="outline" size="sm">
                    {tool.roles.length} roles allowed
                  </Badge>
                </div>
              </div>
            ))}
          </fieldset>
          <p className="flex items-start gap-2 text-caption text-ink-muted">
            <PermissionGlyph size={14} className="mt-0.5 shrink-0" />
            Tool permissions are intent only: the runtime authorizes each call against entitlements
            and roles, and a denial halts depending on the tool policy.
          </p>
        </div>
      </Dialog>

      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title="Delete agent"
        description={deleteTarget === null ? "" : `“${deleteTarget.name}” — admin only.`}
        size="sm"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setDeleteTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              loading={deleteMutation.isPending}
              onClick={() => {
                if (deleteTarget !== null) deleteMutation.mutate(deleteTarget.id);
              }}
            >
              Delete
            </Button>
          </>
        }
      >
        <p className="text-body text-ink-secondary">Existing runs are not deleted by this action.</p>
      </Dialog>
    </div>
  );
}
