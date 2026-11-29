"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { useLiveQuery } from "dexie-react-hooks";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Download, GitBranch, Pencil, RefreshCw, Trash2 } from "lucide-react";
import {
  ContextGlyph,
  ExecutorGlyph,
  HybridExecutionGlyph,
  NucleusGlyph,
  PlusGlyph,
} from "@/components/glyphs";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Card } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Input, Textarea } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import { SegmentedControl, type SegmentedOption } from "@/components/ui/slider";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/progress";
import { ExecutionIndicator } from "@/components/ui/indicators";
import { Tooltip } from "@/components/ui/tooltip";
import { AurelithError, toAurelithError, type AurelithError as AurelithErrorType } from "@/lib/domain/errors";
import {
  createConversationInputSchema,
  MAX_MESSAGE_CHARS,
  type Conversation,
  type ExecutionMode,
  type Message,
} from "@/lib/domain/schemas";
import { evaluateEntitlement } from "@/lib/domain/entitlements";
import {
  appendMessage,
  createConversation,
  deleteConversation,
  listConversations,
  listMessages,
  saveExecution,
} from "@/lib/db/repositories";
import { editUserMessage, forkConversation, truncateMessagesAfter } from "@/lib/db/repositories/intelligence";
import { buildInferencePrompt, conversationIdFromSearch, exportConversation, supersedeRetryMessages } from "@/lib/intelligence/conversation";
import {
  hydrateConversations,
  hydrateMessages,
  replayQueuedConversations,
  syncConversation,
  syncMessage,
} from "@/lib/intelligence/cloud-repository";
import { buildInferenceExecution } from "@/lib/inference/execution";
import { hybridInferenceClient, type InferenceOutcome } from "@/lib/inference/hybrid-client";
import { DEFAULT_MODEL_ID, MODEL_MAP, MODEL_IDS } from "@/lib/inference/models";
import { ROUTE_REASON_LABELS, type RoutingPolicy } from "@/lib/inference/router";
import { isFirebaseConfigured } from "@/lib/firebase/config";
import { useAuth } from "@/lib/hooks/use-auth";
import { useActorId } from "@/stores/auth-store";
import { useActiveWorkspace } from "@/stores/shell-store";
import { useExecutionStore } from "@/stores/execution-store";
import { usePrivacyStore } from "@/stores/privacy-store";
import { toast } from "@/stores/toast-store";
import { useInferenceAvailability } from "@/lib/hooks/use-inference-availability";
import { useRemoteConfigSnapshot } from "@/lib/config/remote-config";
import { formatRelativeTime, nowIso } from "@/lib/utils/date";

const MODE_OPTIONS: readonly SegmentedOption<ExecutionMode>[] = [
  { value: "hybrid", label: "Hybrid", icon: <HybridExecutionGlyph size={14} /> },
  { value: "cloud", label: "Cloud" },
  { value: "local", label: "Local" },
];

const POLICY_LABEL: Readonly<Record<RoutingPolicy, string>> = {
  "local-only": "Local only",
  "cloud-only": "Cloud only",
  "prefer-local": "Prefer local",
  "prefer-cloud": "Prefer cloud",
  auto: "Auto",
  "privacy-restricted": "Privacy restricted",
  "org-controlled": "Org controlled",
};

function policyForMode(mode: ExecutionMode): RoutingPolicy {
  return mode === "local" ? "local-only" : mode === "cloud" ? "cloud-only" : "auto";
}

interface MessageMeta {
  readonly provider?: string | undefined;
  readonly modelId?: string | undefined;
  readonly resolvedSource?: string | undefined;
  readonly latencyMs?: number | undefined;
  readonly totalTokens?: number | undefined;
  readonly routeReason?: string | undefined;
  readonly sdkVersion?: string | null | undefined;
  readonly fallback?: string | undefined;
}

function readMeta(value: Record<string, string | number | boolean | null>): MessageMeta {
  const str = (key: string): string | undefined =>
    typeof value[key] === "string" ? value[key] : undefined;
  const num = (key: string): number | undefined =>
    typeof value[key] === "number" ? value[key] : undefined;

  return {
    ...(str("provider") === undefined ? {} : { provider: str("provider") }),
    ...(str("modelId") === undefined ? {} : { modelId: str("modelId") }),
    ...(str("resolvedSource") === undefined ? {} : { resolvedSource: str("resolvedSource") }),
    ...(num("latencyMs") === undefined ? {} : { latencyMs: num("latencyMs") }),
    ...(num("totalTokens") === undefined ? {} : { totalTokens: num("totalTokens") }),
    ...(str("routeReason") === undefined ? {} : { routeReason: str("routeReason") }),
    ...(str("sdkVersion") === undefined ? {} : { sdkVersion: str("sdkVersion") }),
    ...(str("fallback") === undefined ? {} : { fallback: str("fallback") }),
  };
}

function ProvenanceFooter({ meta }: { meta: MessageMeta }) {
  const bits: string[] = [];
  if (meta.provider !== undefined) bits.push(meta.provider);
  if (meta.modelId !== undefined) bits.push(meta.modelId);
  if (meta.resolvedSource !== undefined) bits.push(meta.resolvedSource);
  if (meta.latencyMs !== undefined) bits.push(`${meta.latencyMs} ms`);
  if (meta.totalTokens !== undefined) bits.push(`${meta.totalTokens} tokens`);
  if (meta.sdkVersion !== undefined && meta.sdkVersion !== null) bits.push(`sdk ${meta.sdkVersion}`);

  if (bits.length === 0 && meta.routeReason === undefined) return null;

  return (
    <footer className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-line-subtle pt-1.5 text-[10px] text-ink-muted">
      <span className="font-mono">{bits.join(" · ")}</span>
      {meta.routeReason === undefined ? null : (
        <span className="rounded-xs border border-line px-1 py-0.5">
          route: {meta.routeReason}
        </span>
      )}
      {meta.fallback === undefined ? null : (
        <span className="rounded-xs border border-[var(--color-state-warning-border)] px-1 py-0.5 text-[var(--color-state-warning)]">
          {meta.fallback}
        </span>
      )}
    </footer>
  );
}

function MessageBubble({
  role,
  content,
  createdAt,
  model,
  failed,
  meta,
  streaming,
  onEdit,
  onRegenerate,
  onBranch,
}: {
  role: string;
  content: string;
  createdAt: string;
  model?: string | null | undefined;
  failed?: boolean;
  meta?: MessageMeta;
  streaming?: boolean;
  onEdit?: () => void;
  onRegenerate?: () => void;
  onBranch?: () => void;
}) {
  const isUser = role === "user";

  return (
    <article
      className={
        isUser
          ? "ml-auto flex max-w-[85%] flex-col gap-1 rounded-lg rounded-br-sm border border-line bg-surface-secondary px-3 py-2"
          : "mr-auto flex max-w-[92%] flex-col gap-1 rounded-lg rounded-bl-sm border border-line-subtle bg-surface-elevated px-3 py-2"
      }
      aria-label={`${isUser ? "You" : "Assistant"} message`}
    >
      <header className="flex items-center gap-1.5 text-[11px] text-ink-muted">
        {isUser ? <NucleusGlyph size={12} /> : <ExecutorGlyph size={12} />}
        <span className="font-medium text-ink-secondary">{isUser ? "You" : "AURELITH"}</span>
        {model === null || model === undefined ? null : (
          <span className="font-mono text-[10px] text-ink-muted">{model}</span>
        )}
        <span aria-hidden="true">·</span>
        <time dateTime={createdAt}>{formatRelativeTime(createdAt)}</time>
        {failed === true ? (
          <Badge tone="danger" size="sm">
            failed
          </Badge>
        ) : null}
        {streaming === true ? <Spinner size="sm" label="Streaming response" /> : null}
      </header>

      {isUser ? (
        <p className="text-body whitespace-pre-wrap text-ink">{content}</p>
      ) : (
        <div className="prose-aurelith flex flex-col gap-2 text-body text-ink">
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            components={{
              p: (props) => <p className="text-body leading-relaxed text-ink" {...props} />,
              a: (props) => (
                <a
                  className="text-accent-ink underline underline-offset-4"
                  target="_blank"
                  rel="noreferrer"
                  {...props}
                />
              ),
              ul: (props) => <ul className="list-disc pl-5 text-body" {...props} />,
              ol: (props) => <ol className="list-decimal pl-5 text-body" {...props} />,
              code: (props) => (
                <code
                  className="rounded-xs border border-line bg-[var(--color-code-background)] px-1 py-0.5 font-mono text-caption"
                  {...props}
                />
              ),
              pre: (props) => (
                <pre
                  className="overflow-x-auto rounded-sm border border-line bg-[var(--color-code-background)] p-2 font-mono text-caption"
                  {...props}
                />
              ),
            }}
          >
            {content}
          </ReactMarkdown>
        </div>
      )}

      {meta === undefined ? null : <ProvenanceFooter meta={meta} />}
      {streaming === true || (onEdit === undefined && onRegenerate === undefined && onBranch === undefined) ? null : (
        <div className="flex gap-1">
          {onEdit === undefined ? null : (
            <IconButton label="Edit and branch from message" size="sm" icon={<Pencil className="size-3" />} onClick={onEdit} />
          )}
          {onRegenerate === undefined ? null : (
            <IconButton label="Regenerate from message" size="sm" icon={<RefreshCw className="size-3" />} onClick={onRegenerate} />
          )}
          {onBranch === undefined ? null : (
            <IconButton label="Branch conversation" size="sm" icon={<GitBranch className="size-3" />} onClick={onBranch} />
          )}
        </div>
      )}
    </article>
  );
}

interface PendingAttempt {
  readonly prompt: string;
  readonly model: string;
  readonly mode: ExecutionMode;
  readonly history: readonly Message[];
  /** Present for retries/regeneration: the prompt is already durable and must not be appended again. */
  readonly userMessageId: string | null;
}

function IntelligenceSurface({ initialConversationId }: { initialConversationId: string | null }) {
  const workspace = useActiveWorkspace();
  const actorId = useActorId();
  const mode = useExecutionStore((state) => state.mode);
  const setMode = useExecutionStore((state) => state.setMode);
  const localOnly = usePrivacyStore((state) => state.localOnly);
  const remoteConfig = useRemoteConfigSnapshot();
  const forceLocalOnly = localOnly || remoteConfig.forceLocalOnly;
  const availability = useInferenceAvailability();
  const { status, claims } = useAuth();

  const [selectedId, setSelectedId] = useState<string | null>(initialConversationId);
  const [createOpen, setCreateOpen] = useState(false);
  const [draftTitle, setDraftTitle] = useState("New conversation");
  const [draftModel, setDraftModel] = useState(DEFAULT_MODEL_ID);
  const [draftMode, setDraftMode] = useState<ExecutionMode>(mode);
  const [createError, setCreateError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Conversation | null>(null);
  const [composer, setComposer] = useState("");
  const [sending, setSending] = useState(false);
  const [streamingText, setStreamingText] = useState<string | null>(null);
  const [sendError, setSendError] = useState<AurelithErrorType | null>(null);
  const [pending, setPending] = useState<PendingAttempt | null>(null);
  const [editTarget, setEditTarget] = useState<Message | null>(null);
  const [editContent, setEditContent] = useState("");
  const [hydratedScope, setHydratedScope] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const streamedRef = useRef("");

  const signedIn = isFirebaseConfigured && status === "signed-in";

  const conversations = useLiveQuery(async () => {
    try {
      return { ok: true as const, data: await listConversations(workspace.id) };
    } catch (error) {
      return { ok: false as const, error: toAurelithError(error) };
    }
  }, [workspace.id]);

  const activeConversation =
    conversations?.ok === true
      ? (conversations.data.find((conversation) => conversation.id === selectedId) ?? null)
      : null;

  const messages = useLiveQuery(async () => {
    if (selectedId === null) return { ok: true as const, data: [] as const };
    try {
      return { ok: true as const, data: await listMessages(selectedId) };
    } catch (error) {
      return { ok: false as const, error: toAurelithError(error) };
    }
  }, [selectedId]);

  useEffect(() => {
    if (!signedIn) return;
    let cancelled = false;
    const scope = `${workspace.id}:${actorId}`;
    void (async () => {
      try {
        await replayQueuedConversations(workspace.id, actorId);
        await hydrateConversations(workspace.id, actorId);
        if (!cancelled) setHydratedScope(scope);
      } catch (error) {
        if (!cancelled) toast.error("Cloud sync unavailable", toAurelithError(error).definition.recovery);
      }
    })();
    return () => { cancelled = true; };
  }, [actorId, signedIn, workspace.id]);

  useEffect(() => {
    if (!signedIn || activeConversation === null || activeConversation.organizationId !== workspace.id) return;
    let cancelled = false;
    void hydrateMessages(activeConversation, actorId).then(() => {
      if (!cancelled) setHydratedScope((scope) => `${scope ?? ""}:${activeConversation.id}`);
    }).catch((error: unknown) => {
      if (!cancelled) toast.error("Thread sync unavailable", toAurelithError(error).definition.recovery);
    });
    return () => { cancelled = true; };
  // Depend on identity, not the Dexie row object: hydration replaces that object on every snapshot.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeConversation?.id, actorId, signedIn, workspace.id]);

  const entitlement = useMemo(
    () => ({
      local: evaluateEntitlement({ planId: workspace.planId, key: "intelligence.local" }).allowed,
      cloud: evaluateEntitlement({ planId: workspace.planId, key: "intelligence.cloud" }).allowed,
    }),
    [workspace.planId],
  );

  const handleCreate = async () => {
    const parsed = createConversationInputSchema.safeParse({
      title: draftTitle,
      model: draftModel,
      executionMode: draftMode,
      projectId: null,
    });

    if (!parsed.success) {
      setCreateError(parsed.error.issues[0]?.message ?? "Invalid conversation details");
      return;
    }

    try {
      const conversation = await createConversation(parsed.data, {
        organizationId: workspace.id,
        createdBy: actorId,
      });
      if (signedIn) {
        try { await syncConversation(conversation, actorId); }
        catch (error) { toast.warning("Saved locally; cloud sync pending", toAurelithError(error).definition.recovery); }
      }
      setCreateError(null);
      setCreateOpen(false);
      setSelectedId(conversation.id);
      setComposer("");
      toast.success("Conversation created", conversation.title);
    } catch (error) {
      const normalized = toAurelithError(error);
      setCreateError(`${normalized.definition.title}. ${normalized.definition.recovery}`);
    }
  };

  const runInference = useCallback(
    async (attempt: PendingAttempt, conversationId: string | null = selectedId) => {
      if (conversationId === null) return;
      const startedAt = nowIso();
      const controller = new AbortController();
      abortRef.current = controller;
      streamedRef.current = "";
      setSending(true);
      setSendError(null);
      setStreamingText("");
      let durableAttempt = attempt;

      // A local-storage failure must never flow into the inference catch block:
      // that would persist the same answer twice as both complete and failed.
      const safePersist = async <T,>(label: string, work: () => Promise<T>): Promise<T | null> => {
        try {
          return await work();
        } catch (error) {
          toast.warning(label, toAurelithError(error).definition.recovery);
          return null;
        }
      };

      const persistAssistant = async (content: string, failed: boolean, errorCode: string | null = null) => {
        const saved = await appendMessage({
          conversationId, organizationId: workspace.id, role: "assistant", content,
          status: failed ? "failed" : "complete", model: attempt.model, errorCode,
          metadata: failed ? { stopped: controller.signal.aborted } : {},
        });
        if (signedIn) {
          try { await syncMessage(saved, actorId); }
          catch (error) { toast.warning("Message saved locally", toAurelithError(error).definition.recovery); }
        }
      };

      try {
        if (durableAttempt.userMessageId === null) {
          const user = await appendMessage({
            conversationId, organizationId: workspace.id, role: "user", content: attempt.prompt,
          });
          durableAttempt = { ...attempt, userMessageId: user.id };
          if (signedIn) {
            try { await syncMessage(user, actorId); }
            catch (error) { toast.warning("Message saved locally", toAurelithError(error).definition.recovery); }
          }
        }

        const result = await hybridInferenceClient.generateStream(
          {
            prompt: buildInferencePrompt(attempt.history, attempt.prompt),
            model: attempt.model,
            mode: attempt.mode,
            signal: controller.signal,
            conversationId,
            ...(signedIn ? { recording: { orgId: workspace.id } } : {}),
            entitlement,
            policy: forceLocalOnly ? "privacy-restricted" : policyForMode(attempt.mode),
            systemInstruction:
              "You are AURELITH, a hybrid intelligence operator. Answer precisely. State uncertainty explicitly. Never invent system state you cannot observe.",
            // A retry or fallback starts a fresh attempt; discard text already
            // streamed by the failed one so messages never mix two answers.
            onAttemptReset: () => {
              streamedRef.current = "";
              setStreamingText("");
            },
          },
          (delta) => {
            streamedRef.current += delta;
            setStreamingText(streamedRef.current);
          },
        );

        if (result.ok) {
          const outcome: InferenceOutcome = result.value;
          const meta: MessageMeta = {
            provider: outcome.output.provenance.provider,
            modelId: outcome.output.provenance.modelId,
            resolvedSource: outcome.output.resolvedSource,
            latencyMs: outcome.output.latencyMs,
            ...(outcome.output.tokenUsage === null ? {} : { totalTokens: outcome.output.tokenUsage.totalTokens }),
            routeReason: ROUTE_REASON_LABELS[outcome.decision.reason],
            ...(outcome.output.provenance.sdkVersion === null ? {} : { sdkVersion: outcome.output.provenance.sdkVersion }),
            ...(outcome.fallbacks.length === 0 ? {} : { fallback: `fallback ×${outcome.fallbacks.length}` }),
          };
          const assistant = await safePersist("Answer not saved locally", () => appendMessage({
            conversationId, organizationId: workspace.id, role: "assistant",
            content: outcome.output.text, model: outcome.output.model,
            tokenCount: outcome.output.tokenUsage?.totalTokens ?? null,
            metadata: {
              provider: meta.provider ?? null, modelId: meta.modelId ?? null,
              resolvedSource: meta.resolvedSource ?? null, latencyMs: meta.latencyMs ?? null,
              totalTokens: meta.totalTokens ?? null, routeReason: meta.routeReason ?? null,
              sdkVersion: meta.sdkVersion ?? null, fallback: meta.fallback ?? null,
            },
          }));
          if (assistant !== null && signedIn) {
            try { await syncMessage(assistant, actorId); }
            catch (error) { toast.warning("Message saved locally", toAurelithError(error).definition.recovery); }
          }
          await safePersist("Execution not recorded locally", () => saveExecution(buildInferenceExecution({
            organizationId: workspace.id, conversationId, agentId: null, model: attempt.model,
            requestedMode: attempt.mode, startedAt, output: outcome.output, error: null,
          })));
          if (outcome.meteringWarning !== null) {
            toast.warning("Metering completion failed", outcome.meteringWarning.definition.recovery);
          } else if (outcome.fallbacks.length > 0) {
            toast.info("Fallback used", outcome.fallbacks.map((event) => `${event.from ?? "start"} → ${event.to}`).join(", "));
          }
          setPending(null);
        } else {
          if (streamedRef.current.trim().length > 0) {
            await safePersist("Partial answer not saved locally", () =>
              persistAssistant(streamedRef.current, true, result.error.code));
          }
          setSendError(controller.signal.aborted ? null : result.error);
          setPending(durableAttempt);
          await safePersist("Execution not recorded locally", () => saveExecution(buildInferenceExecution({
            organizationId: workspace.id, conversationId, agentId: null, model: attempt.model,
            requestedMode: attempt.mode, startedAt, output: null, error: result.error,
          })));
        }
      } catch (error) {
        const normalized = toAurelithError(error);
        if (streamedRef.current.trim().length > 0) {
          await safePersist("Partial answer not saved locally", () =>
            persistAssistant(streamedRef.current, true, normalized.code));
        }
        setSendError(controller.signal.aborted ? null : normalized);
        setPending(durableAttempt);
        toast.error(normalized.definition.title, normalized.definition.recovery);
      } finally {
        abortRef.current = null;
        setStreamingText(null);
        setSending(false);
      }
    },
    [actorId, entitlement, forceLocalOnly, selectedId, signedIn, workspace.id],
  );

  const handleSend = async () => {
    if (activeConversation === null || sending) return;

    const content = composer.trim();
    if (content.length === 0) return;

    // Firebase AI Logic hybrid inference requires device-model initialization on
    // a user gesture. Fire-and-forget: cloud remains available if it fails.
    if (mode !== "local") {
      void hybridInferenceClient.initializeDeviceModel().catch(() => undefined);
    }

    if (forceLocalOnly && mode !== "local") {
      setSendError(
        new AurelithError("LOCAL_MODEL_NOT_READY", {
          context: { reason: "local_only_privacy_mode", requestedMode: mode },
        }),
      );
      return;
    }

    const attempt: PendingAttempt = {
      prompt: content,
      model: activeConversation.model,
      mode,
      history: messages?.ok === true ? messages.data : [],
      userMessageId: null,
    };
    setComposer("");
    await runInference(attempt);
  };

  const createBranchAt = async (message: Message, revisedContent?: string, regenerate = true) => {
    if (activeConversation === null || messages?.ok !== true || sending) return null;
    try {
      const source = messages.data;
      const fork = await forkConversation(activeConversation.id, {
        title: `${activeConversation.title} (${revisedContent === undefined ? "branch" : "edited"})`.slice(0, 140),
        model: activeConversation.model, executionMode: activeConversation.executionMode,
        projectId: activeConversation.projectId ?? null,
      }, { organizationId: workspace.id, createdBy: actorId });
      const copied = await listMessages(fork.id);
      const index = source.findIndex((row) => row.id === message.id);
      const target = copied[index];
      if (target === undefined) throw new AurelithError("SYNC_CONFLICT", { context: { reason: "branch_target_missing" } });
      if (revisedContent !== undefined) {
        await editUserMessage(fork.id, target.id, revisedContent);
      } else if (regenerate) {
        await truncateMessagesAfter(fork.id, target.id);
      }
      const branchMessages = await listMessages(fork.id);
      if (signedIn) {
        await syncConversation(fork, actorId);
        for (const row of branchMessages) await syncMessage(row, actorId);
      }
      setSelectedId(fork.id);
      setEditTarget(null);
      setSendError(null);
      return { fork, messages: branchMessages, targetId: target.id };
    } catch (error) {
      const normalized = toAurelithError(error);
      toast.error(normalized.definition.title, normalized.definition.recovery);
      return null;
    }
  };

  const handleRegenerate = async (message: Message) => {
    const branch = await createBranchAt(message);
    if (branch === null) return;
    const targetIndex = branch.messages.findIndex((row) => row.id === branch.targetId);
    const target = branch.messages[targetIndex];
    if (target === undefined) return;
    await runInference({
      prompt: target.content, model: branch.fork.model, mode,
      history: branch.messages.slice(0, targetIndex), userMessageId: target.id,
    }, branch.fork.id);
  };

  const handleSaveEdit = async () => {
    if (editTarget === null) return;
    const branch = await createBranchAt(editTarget, editContent.trim());
    if (branch === null) return;
    const targetIndex = branch.messages.length - 1;
    const target = branch.messages[targetIndex];
    if (target === undefined) return;
    await runInference({
      prompt: target.content, model: branch.fork.model, mode,
      history: branch.messages.slice(0, targetIndex), userMessageId: target.id,
    }, branch.fork.id);
  };

  const handleRetry = async () => {
    if (sending || pending === null || pending.userMessageId === null || selectedId === null || messages?.ok !== true) return;
    try {
      await supersedeRetryMessages(messages.data, pending.userMessageId);
      await truncateMessagesAfter(selectedId, pending.userMessageId);
      await runInference(pending);
    } catch (error) {
      toast.error("Retry failed", toAurelithError(error).definition.recovery);
    }
  };

  const handleExport = () => {
    if (activeConversation === null || messages?.ok !== true) return;
    const url = URL.createObjectURL(new Blob([exportConversation(activeConversation, messages.data)], { type: "text/markdown" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${activeConversation.title.replace(/[^a-z0-9]+/gi, "-").toLowerCase() || "conversation"}.md`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const handleDelete = async () => {
    if (deleteTarget === null) return;
    try {
      await deleteConversation(deleteTarget.id);
      if (selectedId === deleteTarget.id) setSelectedId(null);
      toast.success("Conversation deleted");
    } catch (error) {
      const normalized = toAurelithError(error);
      toast.error(normalized.definition.title, normalized.definition.recovery);
    } finally {
      setDeleteTarget(null);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Intelligence"
        description="One conversation surface over local, cloud and hybrid execution. Streaming, routing reasons and provenance are recorded per message."
        actions={
          <Button
            size="sm"
            onClick={() => {
              setDraftMode(mode);
              setCreateOpen(true);
            }}
            leadingIcon={<PlusGlyph size={16} />}
          >
            New conversation
          </Button>
        }
      />

      <div className="flex flex-wrap items-center gap-2 text-caption text-ink-muted">
        <Badge tone="outline" size="sm">
          policy: {POLICY_LABEL[policyForMode(mode)]}
        </Badge>
        <Badge tone="neutral" size="sm">
          local: {availability?.local.available === true ? "ready" : "not ready"}
        </Badge>
        <Badge tone="neutral" size="sm">
          cloud: {availability?.cloud.available === true ? "configured" : "unconfigured"}
        </Badge>
        <span>
          {claims?.platformAdmin === true ? "Platform admin" : workspace.role} ·{" "}
          {signedIn
            ? hydratedScope === null ? "syncing cloud history…" : "cloud history synced · metered by the backend"
            : "local demo mode — not metered"}
        </span>
      </div>

      <div className="grid gap-4 lg:grid-cols-[280px_1fr]">
        <Card className="flex max-h-[70dvh] flex-col overflow-hidden">
          <div className="flex items-center justify-between border-b border-line-subtle px-3 py-2">
            <span className="text-caption font-medium text-ink-secondary">Conversations</span>
            <span className="font-mono text-[11px] text-ink-muted">
              {conversations?.ok === true ? conversations.data.length : "—"}
            </span>
          </div>

          <div className="flex-1 overflow-y-auto p-2">
            {conversations === undefined ? (
              <div className="flex flex-col gap-2">
                <Skeleton className="h-10" />
                <Skeleton className="h-10" />
              </div>
            ) : !conversations.ok ? (
              <ErrorState error={conversations.error} compact />
            ) : conversations.data.length === 0 ? (
              <p className="px-2 py-6 text-center text-caption text-ink-muted">
                No conversations yet. Create one to start.
              </p>
            ) : (
              <ul className="flex flex-col gap-0.5">
                {conversations.data.map((conversation) => {
                  const active = conversation.id === selectedId;
                  return (
                    <li key={conversation.id} className="group relative">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedId(conversation.id);
                          setSendError(null);
                        }}
                        aria-current={active ? "true" : undefined}
                        className={
                          active
                            ? "w-full rounded-sm bg-accent-selected px-2 py-2 pr-8 text-left"
                            : "w-full rounded-sm px-2 py-2 pr-8 text-left transition-colors duration-fast hover:bg-surface-secondary"
                        }
                      >
                        <span className="block truncate text-body text-ink">
                          {conversation.title}
                        </span>
                        <span className="block truncate text-[11px] text-ink-muted">
                          {conversation.messageCount} messages ·{" "}
                          {formatRelativeTime(conversation.updatedAt)}
                        </span>
                      </button>
                      <IconButton
                        label={`Delete ${conversation.title}`}
                        size="sm"
                        icon={<Trash2 aria-hidden="true" className="size-4" />}
                        onClick={() => setDeleteTarget(conversation)}
                        className="absolute top-1.5 right-1 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                      />
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </Card>

        <Card className="flex min-h-[70dvh] flex-col overflow-hidden">
          {activeConversation === null ? (
            <div className="flex flex-1 items-center justify-center p-6">
              <EmptyState
                icon={<ContextGlyph size={20} />}
                title="No conversation selected"
                description="Choose a thread on the left, or create one. A conversation pins its model and execution mode so every message is reproducible."
                action={
                  <Button size="sm" onClick={() => setCreateOpen(true)}>
                    New conversation
                  </Button>
                }
              />
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-subtle px-3 py-2">
                <div className="flex min-w-0 flex-col">
                  <h2 className="truncate text-body font-medium text-ink">
                    {activeConversation.title}
                  </h2>
                  <span className="text-[11px] text-ink-muted">
                    {MODEL_MAP[activeConversation.model]?.label ?? activeConversation.model} ·{" "}
                    {activeConversation.messageCount} messages
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <IconButton label="Export conversation as Markdown" size="sm" icon={<Download className="size-4" />} onClick={handleExport} />
                  <ExecutionIndicator
                    mode={mode}
                    {...(availability === null ? {} : { availability })}
                    size="sm"
                  />
                  <SegmentedControl
                    ariaLabel="Execution mode"
                    size="sm"
                    options={MODE_OPTIONS}
                    value={mode}
                    onValueChange={setMode}
                  />
                </div>
              </div>

              <div className="flex-1 space-y-3 overflow-y-auto p-3">
                {messages === undefined ? (
                  <div className="flex flex-col gap-3">
                    <Skeleton className="h-16 w-2/3" />
                    <Skeleton className="ml-auto h-16 w-1/2" />
                  </div>
                ) : !messages.ok ? (
                  <ErrorState error={messages.error} />
                ) : messages.data.length === 0 && streamingText === null ? (
                  <div className="flex h-full items-center justify-center">
                    <EmptyState
                      compact
                      icon={<HybridExecutionGlyph size={20} />}
                      title="Empty thread"
                      description="Send the first message. If no backend is available, the error explains why instead of producing a placeholder answer."
                    />
                  </div>
                ) : (
                  messages.data.map((message) => (
                    <MessageBubble
                      key={message.id}
                      role={message.role}
                      content={message.content}
                      createdAt={message.createdAt}
                      model={message.model}
                      failed={message.status === "failed"}
                      {...(Object.keys(message.metadata).length === 0
                        ? {}
                        : { meta: readMeta(message.metadata) })}
                      {...(sending ? {} : {
                        onBranch: () => { void createBranchAt(message, undefined, false); },
                        ...(message.role === "user" ? {
                          onEdit: () => { setEditTarget(message); setEditContent(message.content); },
                          onRegenerate: () => { void handleRegenerate(message); },
                        } : {}),
                      })}
                    />
                  ))
                )}

                {streamingText === null ? null : (
                  <MessageBubble
                    role="assistant"
                    content={streamingText.length === 0 ? "…" : streamingText}
                    createdAt={nowIso()}
                    model={activeConversation.model}
                    streaming
                  />
                )}

                {sending ? (
                  <div className="flex items-center gap-2 text-caption text-ink-muted">
                    <Spinner size="sm" label="Waiting for model" />
                    Streaming…
                    <button
                      type="button"
                      onClick={() => abortRef.current?.abort()}
                      className="inline-flex items-center gap-1 rounded-sm border border-line px-2 py-0.5 text-caption text-ink-secondary hover:bg-surface-secondary"
                    >
                      Stop
                    </button>
                  </div>
                ) : null}

                {sendError === null ? null : (
                  <ErrorState
                    error={sendError}
                    {...(pending === null
                      ? {}
                      : {
                          onRetry: () => {
                            void handleRetry();
                          },
                        })}
                  />
                )}
              </div>

              <div className="border-t border-line-subtle p-3">
                {editTarget === null ? null : (
                  <div className="mb-3 flex flex-col gap-2 rounded-sm border border-line bg-surface-secondary p-2">
                    <span className="text-caption text-ink-secondary">Edit creates a new branch and replaces this turn.</span>
                    <Textarea aria-label="Edit message" value={editContent} maxLength={MAX_MESSAGE_CHARS} rows={3}
                      onChange={(event) => setEditContent(event.currentTarget.value)} />
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="ghost" onClick={() => setEditTarget(null)}>Cancel</Button>
                      <Button size="sm" loading={sending} disabled={editContent.trim().length === 0}
                        onClick={() => { void handleSaveEdit(); }}>Save and regenerate</Button>
                    </div>
                  </div>
                )}
                <Textarea
                  aria-label="Message"
                  placeholder={
                    forceLocalOnly && mode !== "local"
                      ? "Local-only privacy mode is enabled — switch execution mode to local to send."
                      : "Write a message. Cmd/Ctrl + Enter sends."
                  }
                  value={composer}
                  onChange={(event) => setComposer(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                      event.preventDefault();
                      void handleSend();
                    }
                  }}
                  maxLength={MAX_MESSAGE_CHARS}
                  rows={3}
                  className="resize-none"
                  disabled={sending}
                />
                <div className="mt-2 flex items-center justify-between gap-2">
                  <span className="text-[11px] text-ink-muted">
                    {composer.length}/{MAX_MESSAGE_CHARS} · {POLICY_LABEL[policyForMode(mode)]} ·
                    local {entitlement.local ? "included" : "excluded"}
                  </span>
                  <Tooltip content="Streams the response and records an execution when signed in">
                    <span>
                      <Button
                        size="sm"
                        onClick={() => {
                          void handleSend();
                        }}
                        loading={sending}
                        disabled={composer.trim().length === 0}
                      >
                        Send
                      </Button>
                    </span>
                  </Tooltip>
                </div>
              </div>
            </>
          )}
        </Card>
      </div>

      <Dialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        title="New conversation"
        description="The model and execution mode are pinned to this thread."
        size="md"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={() => {
                void handleCreate();
              }}
            >
              Create
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Input
            label="Title"
            value={draftTitle}
            onChange={(event) => setDraftTitle(event.currentTarget.value)}
            {...(createError === null ? {} : { error: createError })}
            maxLength={140}
          />
          <Select
            label="Model"
            value={draftModel}
            onChange={(event) => setDraftModel(event.currentTarget.value)}
            options={MODEL_IDS.map((id) => ({
              value: id,
              label: `${MODEL_MAP[id]?.label ?? id}${MODEL_MAP[id]?.tier === "premium" ? " (premium)" : ""}`,
            }))}
            hint="Premium models require the Atelier plan or above."
          />
          <div className="flex flex-col gap-1.5">
            <span className="text-label font-medium text-ink-secondary">Execution mode</span>
            <SegmentedControl
              ariaLabel="Execution mode"
              options={MODE_OPTIONS}
              value={draftMode}
              onValueChange={setDraftMode}
            />
          </div>
          <p className="text-caption text-ink-muted">
            Model availability is verified at send time. See{" "}
            <Link
              href="/docs#configuration"
              className="text-accent-ink underline-offset-4 hover:underline"
            >
              configuration
            </Link>{" "}
            for Firebase AI Logic setup.
          </p>
        </div>
      </Dialog>

      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title="Delete conversation"
        description={
          deleteTarget === null
            ? ""
            : `“${deleteTarget.title}” and its ${deleteTarget.messageCount} messages will be removed from this device.`
        }
        size="sm"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setDeleteTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => {
                void handleDelete();
              }}
            >
              Delete
            </Button>
          </>
        }
      >
        <p className="text-body text-ink-secondary">
          This cannot be undone. Execution records for the thread remain in the local audit trail.
        </p>
      </Dialog>
    </div>
  );
}

function IntelligenceRoute() {
  const searchParams = useSearchParams();
  const conversationId = conversationIdFromSearch(searchParams.get("conversation"), searchParams.get("c"));

  return (
    <IntelligenceSurface
      key={conversationId ?? "no-conversation"}
      initialConversationId={conversationId}
    />
  );
}

export default function IntelligencePage() {
  return (
    <Suspense
      fallback={
        <div className="flex flex-col gap-4">
          <Skeleton className="h-10 w-64" />
          <Skeleton className="h-[60dvh]" />
        </div>
      }
    >
      <IntelligenceRoute />
    </Suspense>
  );
}
