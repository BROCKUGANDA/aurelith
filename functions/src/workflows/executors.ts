/**
 * Node executors.
 *
 * Real behaviour only. Nodes that need an unavailable capability fail with the
 * taxonomy code that tells the operator why (`MODEL_UNAVAILABLE`,
 * `INTEGRATION_UNAVAILABLE`) — the run records the failure; nothing is simulated.
 */

import { Collections, getDb } from "../lib/firebase";
import { AurelithError } from "../lib/errors";
import { readString } from "../lib/values";
import { searchKnowledge } from "../knowledge/retrieve";
import { evaluateConditionInput } from "./conditions";
import { performIntegrationHttp, type HostResolver } from "./http";
 import type { ModelProvider } from "./ai";
 import type { NodeType } from "./types";
import type { Caller } from "../lib/authz";
export interface ResolvedIntegration {
  readonly integrationId: string;
  readonly kind: string | undefined;
  readonly status: string | undefined;
  readonly allowedHosts: readonly string[];
}

export interface NodeExecutionContext {
  readonly orgId: string;
  readonly workflowId: string;
  readonly runId: string;
  readonly nodeId: string;
  readonly nodeType: NodeType;
  readonly attempt: number;
  readonly config: Readonly<Record<string, unknown>>;
  /** Merged output of the upstream node(s), or the run inputs for entry children. */
  readonly input: unknown;
  readonly inputs: Readonly<Record<string, unknown>>;
  /** `{inputs, nodes: {nodeId: output}}` for condition evaluation. */
  readonly scope: Readonly<Record<string, unknown>>;
  readonly nowMs: number;
  readonly modelProvider?: ModelProvider;
  readonly knowledgeCaller?: Caller;
  readonly fetchImpl?: typeof fetch;
  readonly resolveHost?: HostResolver;
  readonly loadIntegration?: (integrationId: string) => Promise<ResolvedIntegration | null>;
}

export type NodeExecutor = (context: NodeExecutionContext) => Promise<unknown>;

function asText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** Replaces `{{input}}` / `{{inputs.name}}` — no template engine, no eval. */
export function renderTemplate(
  template: string,
  input: unknown,
  inputs: Readonly<Record<string, unknown>>,
): string {
  return template.replace(/\{\{\s*(input|inputs\.[A-Za-z0-9_.-]+)\s*\}\}/g, (_match, token: string) => {
    if (token === "input") return asText(input);
    const path = token.slice("inputs.".length);
    let cursor: unknown = inputs;
    for (const segment of path.split(".")) {
      if (typeof cursor !== "object" || cursor === null) return "";
      cursor = (cursor as Record<string, unknown>)[segment];
    }
    return asText(cursor);
  });
}

async function loadIntegrationDoc(integrationId: string, orgId: string): Promise<ResolvedIntegration | null> {
  const snap = await getDb().collection(Collections.integrations).doc(integrationId).get();
  if (!snap.exists) return null;
  if (readString(snap.get("orgId")) !== orgId) return null;
  const hostsRaw = snap.get("allowedHosts");
  const allowedHosts = Array.isArray(hostsRaw)
    ? hostsRaw.filter((entry): entry is string => typeof entry === "string")
    : [];
  return {
    integrationId,
    kind: readString(snap.get("kind")),
    status: readString(snap.get("status")),
    allowedHosts,
  };
}

export const NODE_EXECUTORS: Readonly<Record<NodeType, NodeExecutor>> = {
  "trigger.manual": async (context) => ({
    trigger: "manual",
    startedAtMs: context.nowMs,
  }),
  "trigger.schedule": async (context) => ({
    trigger: "schedule",
    startedAtMs: context.nowMs,
  }),
  "trigger.webhook": async (context) => ({
    trigger: "webhook",
    startedAtMs: context.nowMs,
  }),

  "ai.generate": async (context) => {
    const provider = context.modelProvider;
    if (provider === undefined || !provider.configured) {
      throw new AurelithError(
        "MODEL_UNAVAILABLE",
        "No model provider is configured for ai.generate.",
        { reason: "model_provider_disabled" },
      );
    }
    const template = typeof context.config["promptTemplate"] === "string"
      ? context.config["promptTemplate"]
      : "{{input}}";
    const prompt = renderTemplate(template, context.input, context.inputs);
    if (prompt.trim() === "") {
      throw new AurelithError("INFERENCE_INVALID_OUTPUT", undefined, { reason: "empty_prompt" });
    }
    const result = await provider.generate({
      prompt,
      ...(typeof context.config["modelId"] === "string" ? { modelId: context.config["modelId"] } : {}),
      ...(typeof context.config["maxOutputTokens"] === "number"
        ? { maxOutputTokens: context.config["maxOutputTokens"] }
        : {}),
    });
    return { text: result.text, modelId: result.modelId };
  },

  "knowledge.retrieve": async (context) => {
    const query = asText(context.input).trim();
    if (query === "") {
      throw new AurelithError("WORKFLOW_INVALID", "Retrieval node needs a query input.", {
        reason: "empty_query",
      });
    }
    const k = typeof context.config["k"] === "number" ? context.config["k"] : 5;
    const modeRaw = context.config["mode"];
    const mode = modeRaw === "lexical" || modeRaw === "semantic" || modeRaw === "auto" ? modeRaw : "auto";
    const collectionId =
      typeof context.config["collectionId"] === "string" ? context.config["collectionId"] : undefined;
    const result = await searchKnowledge(
      {
        orgId: context.orgId,
        query,
        k,
        mode,
        ...(collectionId === undefined ? {} : { collectionId }),
        ...(context.knowledgeCaller === undefined ? {} : { caller: context.knowledgeCaller }),
      },
      context.nowMs,
    );
    return {
      mode: result.mode,
      degraded: result.degraded,
      ...(result.reason === undefined ? {} : { reason: result.reason }),
      results: result.results,
      citations: result.citations,
    };
  },

  "integration.http": async (context) => {
    const integrationId = context.config["integrationId"];
    const url = context.config["url"];
    const method = context.config["method"];
    if (typeof integrationId !== "string" || typeof url !== "string") {
      throw new AurelithError("WORKFLOW_INVALID", "HTTP node config is incomplete.", {
        reason: "invalid_config",
      });
    }
    const integration = context.loadIntegration === undefined
      ? await loadIntegrationDoc(integrationId, context.orgId)
      : await context.loadIntegration(integrationId);
    if (integration === null) {
      throw new AurelithError("INTEGRATION_UNAVAILABLE", "Integration not found for this org.", {
        reason: "integration_missing",
      });
    }
    if (integration.allowedHosts.length === 0) {
      throw new AurelithError("INTEGRATION_UNAVAILABLE", "Integration has no allowlisted hosts.", {
        reason: "integration_allowlist_empty",
      });
    }
    const headersRaw = context.config["headers"];
    const headers =
      typeof headersRaw === "object" && headersRaw !== null
        ? Object.fromEntries(
            Object.entries(headersRaw).filter(
              (entry): entry is [string, string] => typeof entry[1] === "string",
            ),
          )
        : {};
    const result = await performIntegrationHttp({
      config: {
        method: method === "GET" ? "GET" : "POST",
        url,
        headers,
        ...(typeof context.config["body"] === "string"
          ? { body: renderTemplate(context.config["body"], context.input, context.inputs) }
          : {}),
      },
      allowlist: integration.allowedHosts,
      ...(context.fetchImpl === undefined ? {} : { fetchImpl: context.fetchImpl }),
      ...(context.resolveHost === undefined ? {} : { resolve: context.resolveHost }),
    });
    // The body is returned to downstream nodes but never persisted or logged.
    return {
      status: result.status,
      bytes: result.bytes,
      contentType: result.contentType,
      bodySummary: result.bodySummary,
      body: result.bodyText,
    };
  },

  "logic.branch": async (context) => ({
    result: evaluateConditionInput(context.config["condition"], context.scope),
  }),

  "logic.parallel": async (context) => context.input,

  "approval.human": async (context) => ({
    approved: true,
    nodeId: context.nodeId,
  }),

  "output.return": async (context) => {
    const template = context.config["valueTemplate"];
    if (typeof template === "string" && template.trim() !== "") {
      return { value: renderTemplate(template, context.input, context.inputs) };
    }
    return { value: context.input };
  },
};
