"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Trash2 } from "lucide-react";
import { ChevronGlyph, WorkflowGlyph } from "@/components/glyphs";
import { PageHeader } from "@/components/shell/page-header";
import { WorkspaceRequired } from "@/components/shell/workspace-required";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Textarea } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { toAurelithError, type AurelithError } from "@/lib/domain/errors";
import { useOrgContext } from "@/lib/data/hooks";
import { queryKeys } from "@/lib/data/query-keys";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  NODE_TYPE_META,
  NODE_TYPES,
  NODE_HEIGHT,
  NODE_WIDTH,
  addNode,
  autoLayout,
  configIssues,
  connect,
  createEmptyDraft,
  deleteEdge,
  deleteNode,
  localPrechecks,
  nodeType,
  setEdgeLabel,
  updateNode,
  type EdgeLabel,
  type Layout,
  type NodePosition,
  type NodeType,
  type WorkflowDraft,
} from "@/lib/workflows/graph";
import {
  callableWorkflowGateway,
  getWorkflow,
  saveWorkflowDraft,
  type Violation,
} from "@/lib/workflows/remote";
import { toast } from "@/stores/toast-store";
import { cn } from "@/lib/utils/cn";

interface FieldSpec {
  readonly key: string;
  readonly label: string;
  readonly kind: "text" | "textarea" | "number" | "select" | "json";
  readonly required?: boolean;
  readonly options?: readonly string[];
  readonly min?: number;
  readonly max?: number;
  readonly placeholder?: string;
}

const FIELDS: Readonly<Record<NodeType, readonly FieldSpec[]>> = {
  "trigger.manual": [],
  "trigger.schedule": [{ key: "intervalMinutes", label: "Interval (minutes)", kind: "number", min: 5, max: 1_440, required: true }],
  "trigger.webhook": [{ key: "secretRef", label: "Secret reference", kind: "text", placeholder: "webhooks/inbound" }],
  "ai.generate": [
    { key: "promptTemplate", label: "Prompt template", kind: "textarea", required: true, placeholder: "Summarise: {{input}}" },
    { key: "modelId", label: "Model id (optional)", kind: "text" },
    { key: "maxOutputTokens", label: "Max output tokens", kind: "number", min: 1, max: 8_192 },
  ],
  "knowledge.retrieve": [
    { key: "k", label: "Top k", kind: "number", min: 1, max: 20 },
    { key: "mode", label: "Mode", kind: "select", options: ["auto", "lexical", "semantic"] },
    { key: "collectionId", label: "Collection id (optional)", kind: "text" },
  ],
  "integration.http": [
    { key: "integrationId", label: "Integration id", kind: "text", required: true },
    { key: "method", label: "Method", kind: "select", options: ["GET", "POST"], required: true },
    { key: "url", label: "URL", kind: "text", required: true },
    { key: "body", label: "Body (optional)", kind: "textarea" },
  ],
  "logic.branch": [{ key: "condition", label: "Condition (JSON)", kind: "json", required: true }],
  "logic.parallel": [],
  "approval.human": [
    { key: "ttlMs", label: "Approval TTL (ms, ≥60000)", kind: "number", min: 60_000, required: true },
    { key: "instructions", label: "Instructions", kind: "text" },
  ],
  "output.return": [{ key: "valueTemplate", label: "Value template", kind: "text" }],
};

function readField(config: Record<string, unknown>, spec: FieldSpec): string {
  const value = config[spec.key];
  if (value === undefined || value === null) return "";
  if (spec.kind === "json") return JSON.stringify(value, null, 2);
  return String(value);
}

function writeField(config: Record<string, unknown>, spec: FieldSpec, raw: string): Record<string, unknown> {
  const next = { ...config };
  if (raw.length === 0) {
    delete next[spec.key];
    return next;
  }
  if (spec.kind === "number") {
    const parsed = Number(raw);
    next[spec.key] = Number.isFinite(parsed) ? parsed : raw;
    return next;
  }
  if (spec.kind === "json") {
    try {
      next[spec.key] = JSON.parse(raw) as unknown;
      return next;
    } catch {
      next[spec.key] = raw;
      return next;
    }
  }
  next[spec.key] = raw;
  return next;
}

export function WorkflowBuilder() {
  const params = useSearchParams();
  const workflowIdParam = params.get("id");
  const { context, error: contextError } = useOrgContext();
  const queryClient = useQueryClient();

  const existing = useQuery({
    queryKey: queryKeys.workflow(context?.orgId ?? "none", workflowIdParam ?? "new"),
    enabled: context !== null && workflowIdParam !== null,
    queryFn: async () => {
      if (context === null || workflowIdParam === null) return null;
      return getWorkflow(context, workflowIdParam);
    },
  });

  const [draft, setDraft] = useState<WorkflowDraft>(() => createEmptyDraft());
  const [layout, setLayout] = useState<Layout>({});
  const [selected, setSelected] = useState<string | null>(null);
  const [serverViolations, setServerViolations] = useState<Violation[] | null>(null);
  const [validating, setValidating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [workflowId, setWorkflowId] = useState<string | null>(workflowIdParam);
  const [published, setPublished] = useState<{ version: number; versionId: string } | null>(null);
  const [error, setError] = useState<AurelithError | null>(null);
  const [pendingSource, setPendingSource] = useState<string | null>(null);
  const [pendingLabel, setPendingLabel] = useState<EdgeLabel | undefined>(undefined);
  const [dragging, setDragging] = useState<{ nodeId: string; offsetX: number; offsetY: number } | null>(null);
  const [loadedId, setLoadedId] = useState<string | null>(null);
  const [history, setHistory] = useState<WorkflowDraft[]>([]);
  const [future, setFuture] = useState<WorkflowDraft[]>([]);
  const canvasRef = useRef<HTMLDivElement | null>(null);

  // Loading a server record into editable local state is an external-data
  // subscription, not derived render state. React Compiler is not enabled.
  useEffect(() => {
    const record = existing.data ?? null;
    if (record === null || record.id === loadedId) return;
    const parsed = record.draft as WorkflowDraft | null;
    if (parsed !== null && typeof parsed === "object" && Array.isArray(parsed.nodes)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- adopting a fetched record
      setDraft(parsed);
      setLayout(autoLayout(parsed));
      setLoadedId(record.id);
      setWorkflowId(record.id);
    }
  }, [existing.data, loadedId]);

  const prechecks = useMemo(() => localPrechecks(draft), [draft]);
  const selectedNode = draft.nodes.find((node) => node.id === selected) ?? null;

  const commit = (next: WorkflowDraft) => {
    setHistory((current) => [...current.slice(-49), draft]);
    setFuture([]);
    setDraft(next);
    setServerViolations(null);
  };

  const undo = () => {
    setHistory((current) => {
      const previous = current[current.length - 1];
      if (previous === undefined) return current;
      setFuture((f) => [draft, ...f].slice(0, 50));
      setDraft(previous);
      return current.slice(0, -1);
    });
  };

  const redo = () => {
    setFuture((current) => {
      const next = current[0];
      if (next === undefined) return current;
      setHistory((h) => [...h.slice(-49), draft]);
      setDraft(next);
      return current.slice(1);
    });
  };

  if (context === null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Workflow builder" description="Author a graph, validate it on the server, publish a version." />
        {contextError === null ? <WorkspaceRequired feature="Workflow builder" /> : <ErrorState error={contextError} />}
      </div>
    );
  }
  const ctx = context;
  const canEdit = ctx.isAdmin;

  const onCanvasPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (dragging === null) return;
    const rect = canvasRef.current?.getBoundingClientRect();
    if (rect === undefined) return;
    const position: NodePosition = {
      x: Math.max(8, event.clientX - rect.left - dragging.offsetX),
      y: Math.max(8, event.clientY - rect.top - dragging.offsetY),
    };
    setLayout((current) => ({ ...current, [dragging.nodeId]: position }));
  };

  const startDrag = (event: React.PointerEvent<HTMLButtonElement>, nodeId: string) => {
    if (!canEdit) return;
    const rect = canvasRef.current?.getBoundingClientRect();
    const position = layout[nodeId];
    if (rect === undefined || position === undefined) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging({
      nodeId,
      offsetX: event.clientX - rect.left - position.x,
      offsetY: event.clientY - rect.top - position.y,
    });
  };

  const tryConnect = (targetId: string) => {
    if (pendingSource === null) return;
    const result = connect(draft, pendingSource, targetId, pendingLabel);
    if (!result.ok) {
      setError(toAurelithError(new Error(result.error ?? "connection refused")));
      return;
    }
    commit(result.draft);
    setPendingSource(null);
    setPendingLabel(undefined);
    setError(null);
  };

  const validate = async () => {
    setValidating(true);
    setError(null);
    try {
      const result = await callableWorkflowGateway.validate(ctx.orgId, draft);
      setServerViolations(result.violations);
      return result.valid;
    } catch (cause) {
      setError(toAurelithError(cause));
      return false;
    } finally {
      setValidating(false);
    }
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const valid = await validate();
      if (!valid) {
        toast.warning("Not saved", "Fix the server violations first.");
        return;
      }
      const result = await saveWorkflowDraft(ctx, { workflowId, draft });
      setWorkflowId(result.workflowId);
      await queryClient.invalidateQueries({ queryKey: queryKeys.workflows(ctx.orgId) });
      toast.success("Draft saved", "Publishing creates an immutable version.");
    } catch (cause) {
      setError(toAurelithError(cause));
    } finally {
      setSaving(false);
    }
  };

  const publish = async () => {
    if (workflowId === null) return;
    setPublishing(true);
    setError(null);
    try {
      const result = await callableWorkflowGateway.publish(workflowId);
      setPublished({ version: result.version, versionId: result.versionId });
      toast.success(`Published v${result.version}`, "This version is immutable; further edits stay in the draft.");
    } catch (cause) {
      setError(toAurelithError(cause));
    } finally {
      setPublishing(false);
    }
  };

  const nodeById = new Map(draft.nodes.map((node) => [node.id, node]));

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="Workflow builder"
        description="The server validates and executes. Local checks are convenience; the verdict below is the server's."
        breadcrumbs={[{ label: "Workflows", href: "/app/workflows" }, { label: draft.name }]}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={canEdit ? "accent" : "neutral"} size="sm">
              {canEdit ? "admin" : "read-only"}
            </Badge>
            <Button size="sm" variant="secondary" onClick={undo} disabled={history.length === 0}>
              Undo
            </Button>
            <Button size="sm" variant="secondary" onClick={redo} disabled={future.length === 0}>
              Redo
            </Button>
            <Button size="sm" variant="secondary" loading={validating} onClick={() => void validate()}>
              Validate
            </Button>
            <Button size="sm" loading={saving} disabled={!canEdit} onClick={() => void save()}>
              Save draft
            </Button>
            <Button size="sm" loading={publishing} disabled={!canEdit || workflowId === null || serverViolations === null || serverViolations.length > 0} onClick={() => void publish()}>
              Publish
            </Button>
          </div>
        }
      />

      {error === null ? null : <ErrorState error={error} />}
      {published === null ? null : (
        <p className="rounded-sm border border-[var(--color-state-success-border)] bg-[var(--color-state-success-surface)] p-2.5 text-caption text-ink">
          Published v{published.version} ({published.versionId}). The version is immutable: editing this
          draft does not change it, and a new publish creates v{published.version + 1}.
        </p>
      )}

      <div className="grid gap-3 lg:grid-cols-[200px_1fr_300px]">
        <Card className="flex flex-col">
          <CardHeader>
            <CardTitle as="h2">Palette</CardTitle>
            <CardDescription>Add a node, then connect it.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-1">
            {NODE_TYPES.map((type) => (
              <button
                key={type}
                type="button"
                disabled={!canEdit}
                onClick={() => {
                  const change = addNode(draft, type, { x: 60, y: 60 + draft.nodes.length * 40 }, layout);
                  commit(change.draft);
                  if (change.layout !== undefined) setLayout(change.layout);
                  if (change.nodeId !== undefined) setSelected(change.nodeId);
                }}
                className="flex items-center justify-between gap-2 rounded-sm border border-line px-2 py-1.5 text-left text-caption text-ink-secondary transition-colors duration-fast hover:bg-surface-secondary disabled:opacity-50"
              >
                <span className="truncate">{NODE_TYPE_META[type].label}</span>
                <span className="font-mono text-[10px] text-ink-muted">{type}</span>
              </button>
            ))}
          </CardContent>
        </Card>

        <Card className="flex min-h-[520px] flex-col overflow-hidden">
          <CardHeader className="flex-row items-center justify-between">
            <div>
              <CardTitle as="h2">Graph</CardTitle>
              <CardDescription>
                Drag the node header to move. Click an output port, then an input port, to connect.
                {pendingSource === null ? "" : ` Connecting from ${nodeById.get(pendingSource)?.name ?? pendingSource}.`}
              </CardDescription>
            </div>
            <span className="font-mono text-[11px] text-ink-muted">
              {draft.nodes.length} nodes · {draft.edges.length} edges
            </span>
          </CardHeader>
          <CardContent className="flex-1 p-0">
            <div
              ref={canvasRef}
              className="relative min-h-[460px] w-full overflow-auto bg-surface-secondary/30 grid-lines"
              onPointerMove={onCanvasPointerMove}
              onPointerUp={() => setDragging(null)}
            >
              <svg className="pointer-events-none absolute inset-0 size-full" aria-hidden="true">
                {draft.edges.map((edge) => {
                  const from = layout[edge.from];
                  const to = layout[edge.to];
                  if (from === undefined || to === undefined) return null;
                  const x1 = from.x + NODE_WIDTH;
                  const y1 = from.y + NODE_HEIGHT / 2;
                  const x2 = to.x;
                  const y2 = to.y + NODE_HEIGHT / 2;
                  return (
                    <g key={edge.id}>
                      <path
                        d={`M ${x1} ${y1} C ${x1 + 60} ${y1}, ${x2 - 60} ${y2}, ${x2} ${y2}`}
                        fill="none"
                        stroke="var(--color-border-strong)"
                        strokeWidth={1.5}
                      />
                      {edge.label === undefined ? null : (
                        <text x={(x1 + x2) / 2} y={(y1 + y2) / 2 - 6} textAnchor="middle" fontSize={11} fill="var(--color-text-muted)">
                          {edge.label}
                        </text>
                      )}
                    </g>
                  );
                })}
              </svg>

              {draft.nodes.map((node) => {
                const position = layout[node.id] ?? { x: 48, y: 48 };
                const isSelected = selected === node.id;
                const meta = NODE_TYPE_META[node.type];
                return (
                  <div
                    key={node.id}
                    className={cn(
                      "absolute rounded-md border bg-surface-elevated shadow-sm",
                      isSelected ? "border-line-focus" : "border-line",
                    )}
                    style={{ left: position.x, top: position.y, width: NODE_WIDTH, height: NODE_HEIGHT }}
                  >
                    <button
                      type="button"
                      onPointerDown={(event) => startDrag(event, node.id)}
                      onClick={() => setSelected(node.id)}
                      className="flex w-full items-center gap-1.5 rounded-t-md border-b border-line-subtle px-2 py-1 text-left text-caption font-medium text-ink"
                    >
                      <WorkflowGlyph size={12} className="text-ink-muted" />
                      <span className="truncate">{node.name ?? meta.label}</span>
                    </button>
                    <div className="flex flex-col gap-1 px-2 py-1">
                      <span className="font-mono text-[10px] text-ink-muted">{node.type}</span>
                      <div className="flex items-center justify-between gap-1">
                        <button
                          type="button"
                          aria-label={`Connect from ${node.name ?? node.id}`}
                          disabled={!canEdit || meta.terminal}
                          onClick={() => {
                            const rule = meta.requiresApproval ? "approved" : meta.type === "logic.branch" ? "true" : undefined;
                            setPendingSource(node.id);
                            setPendingLabel(rule as EdgeLabel | undefined);
                          }}
                          className={cn(
                            "rounded-full border px-1.5 py-0.5 text-[10px]",
                            pendingSource === node.id ? "border-accent text-accent-ink" : "border-line text-ink-muted",
                          )}
                        >
                          out
                        </button>
                        <button
                          type="button"
                          aria-label={`Connect into ${node.name ?? node.id}`}
                          disabled={!canEdit}
                          onClick={() => tryConnect(node.id)}
                          className="rounded-full border border-line px-1.5 py-0.5 text-[10px] text-ink-muted"
                        >
                          in
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>

        <Card className="flex flex-col">
          <CardHeader>
            <CardTitle as="h2">{selectedNode === null ? "Inspector" : "Node config"}</CardTitle>
            <CardDescription>
              {selectedNode === null ? "Select a node to edit its config." : selectedNode.type}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {selectedNode === null ? (
              <EmptyState
                compact
                icon={<WorkflowGlyph size={18} />}
                title="Nothing selected"
                description="Node configuration is generated from the type's schema; the server re-validates it."
              />
            ) : (
              <>
                <Input
                  label="Name"
                  value={selectedNode.name ?? ""}
                  onChange={(event) => setDraft(updateNode(draft, selectedNode.id, { name: event.currentTarget.value }))}
                />
                {FIELDS[selectedNode.type].map((spec) => {
                  const value = readField(selectedNode.config, spec);
                  const onChange = (raw: string) =>
                    setDraft(updateNode(draft, selectedNode.id, { config: writeField(selectedNode.config, spec, raw) }));
                  return spec.kind === "textarea" || spec.kind === "json" ? (
                    <Textarea
                      key={spec.key}
                      label={spec.label}
                      required={spec.required ?? false}
                      value={value}
                      onChange={(event) => onChange(event.currentTarget.value)}
                      rows={spec.kind === "json" ? 4 : 3}
                      className={spec.kind === "json" ? "font-mono text-caption" : undefined}
                    />
                  ) : spec.kind === "select" ? (
                    <Select
                      key={spec.key}
                      label={spec.label}
                      value={value.length === 0 ? (spec.options?.[0] ?? "") : value}
                      onChange={(event) => onChange(event.currentTarget.value)}
                      options={(spec.options ?? []).map((option) => ({ value: option, label: option }))}
                    />
                  ) : (
                    <Input
                      key={spec.key}
                      label={spec.label}
                      required={spec.required ?? false}
                      type={spec.kind === "number" ? "number" : "text"}
                      min={spec.min}
                      max={spec.max}
                      placeholder={spec.placeholder}
                      value={value}
                      onChange={(event) => onChange(event.currentTarget.value)}
                    />
                  );
                })}
                {configIssues(selectedNode.type, selectedNode.config).map((issue) => (
                  <p key={issue} className="text-caption text-danger">
                    {issue}
                  </p>
                ))}
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setDraft(deleteNode(draft, selectedNode.id));
                      setSelected(null);
                      setServerViolations(null);
                    }}
                  >
                    Delete node
                  </Button>
                </div>
                <div className="flex flex-col gap-1">
                  <p className="text-label text-ink-secondary">Outgoing edges</p>
                  {draft.edges.filter((edge) => edge.from === selectedNode.id).length === 0 ? (
                    <p className="text-caption text-ink-muted">None.</p>
                  ) : (
                    draft.edges
                      .filter((edge) => edge.from === selectedNode.id)
                      .map((edge) => (
                        <div key={edge.id} className="flex items-center justify-between gap-2 rounded-sm border border-line px-2 py-1">
                          <span className="truncate text-caption text-ink-secondary">
                            → {nodeById.get(edge.to)?.name ?? edge.to}
                            {edge.label === undefined ? "" : ` (${edge.label})`}
                          </span>
                          <div className="flex items-center gap-1">
                            {nodeType(draft, selectedNode.id) === "logic.branch" ? (
                              <Select
                                aria-label="Edge label"
                                value={edge.label ?? "true"}
                                onChange={(event) => setDraft(setEdgeLabel(draft, edge.id, event.currentTarget.value as EdgeLabel))}
                                options={[
                                  { value: "true", label: "true" },
                                  { value: "false", label: "false" },
                                ]}
                                containerClassName="w-20"
                              />
                            ) : null}
                            <button
                              type="button"
                              aria-label="Delete edge"
                              onClick={() => setDraft(deleteEdge(draft, edge.id))}
                              className="rounded-sm p-1 text-ink-muted hover:text-danger"
                            >
                              <Trash2 aria-hidden="true" className="size-3.5" />
                            </button>
                          </div>
                        </div>
                      ))
                  )}
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle as="h2">Validation</CardTitle>
          <CardDescription>
            Local pre-checks are shown first for convenience; the server verdict is authoritative and is
            rendered verbatim.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          {prechecks.length === 0 ? (
            <p className="text-caption text-ink-muted">No local pre-check failures.</p>
          ) : (
            <ul className="flex flex-col gap-1">
              {prechecks.map((issue, index) => (
                <li key={`${issue.code}-${index}`} className="text-caption text-ink-muted">
                  <Badge tone="warning" size="sm">
                    local: {issue.code}
                  </Badge>{" "}
                  <button
                    type="button"
                    className="underline underline-offset-4 hover:text-ink"
                    onClick={() => {
                      if (issue.nodeId !== undefined) setSelected(issue.nodeId);
                    }}
                  >
                    {issue.message}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {serverViolations === null ? (
            <p className="text-caption text-ink-muted">
              Run “Validate” to get the server verdict for every node and edge.
            </p>
          ) : serverViolations.length === 0 ? (
            <p className="rounded-sm border border-[var(--color-state-success-border)] bg-[var(--color-state-success-surface)] p-2 text-caption text-ink">
              Server verdict: valid. Publishing creates an immutable version.
            </p>
          ) : (
            <ul className="flex flex-col gap-1">
              {serverViolations.map((violation, index) => (
                <li key={`${violation.code}-${index}`} className="rounded-sm border border-[var(--color-state-error-border)] bg-[var(--color-state-error-surface)] p-2 text-caption text-ink">
                  <Badge tone="danger" size="sm">
                    {violation.code}
                  </Badge>{" "}
                  <button
                    type="button"
                    className="underline underline-offset-4"
                    onClick={() => {
                      if (violation.nodeId !== undefined) setSelected(violation.nodeId);
                    }}
                  >
                    {violation.message}
                  </button>
                  {violation.nodeId === undefined ? null : (
                    <span className="ml-1 font-mono text-[10px] text-ink-muted">node {violation.nodeId}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
          <Link href="/app/workflows" className="text-caption text-accent-ink underline underline-offset-4">
            <ChevronGlyph size={12} className="mr-1 inline rotate-180" />
            Back to workflows
          </Link>
        </CardContent>
      </Card>
    </div>
  );
}
