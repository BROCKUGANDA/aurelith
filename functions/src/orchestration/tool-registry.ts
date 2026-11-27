/**
 * Tool registry.
 *
 * A tool is trusted only because it is *registered*: its input/output schemas,
 * permission requirements, timeout, retry policy, idempotency policy and audit
 * policy are declared here and validated at module load. An unregistered tool id
 * can never be invoked, so a model (or a caller) cannot invent capabilities.
 *
 * Boot fails loudly on duplicate ids or contract violations — a registry that
 * silently accepts a second "usage.summary" is how two different behaviours end
 * up sharing one name.
 */

import type { z } from "zod";
import type { Caller, SystemRoleKey } from "../lib/authz";

/** Hard platform ceilings; no tool may declare more. */
export const MAX_TOOL_TIMEOUT_MS = 30_000;
export const MAX_TOOL_ATTEMPTS = 2;

export interface RetryPolicy {
  readonly maxAttempts: number;
  readonly backoffMs: number;
}

export interface AuditPolicy {
  readonly auditInput: boolean;
  readonly auditOutput: boolean;
}

export interface RequiredPermissions {
  /** Every listed entitlement must be active. */
  readonly entitlements?: readonly string[];
  /** At least one of these role keys must be held (set semantics). */
  readonly roles?: readonly SystemRoleKey[];
}

export type IdempotencyPolicy = "required" | "none";

export interface ToolDefinition {
  readonly toolId: string;
  readonly name: string;
  readonly description: string;
  readonly inputSchema: z.ZodTypeAny;
  readonly outputSchema: z.ZodTypeAny;
  readonly requiredPermissions: RequiredPermissions;
  readonly executionEnvironment: "server";
  readonly timeoutMs: number;
  readonly retryPolicy: RetryPolicy;
  readonly idempotencyPolicy: IdempotencyPolicy;
  readonly requiresApproval: boolean;
  readonly auditPolicy: AuditPolicy;
}

export class ToolRegistryError extends Error {
  readonly toolId: string | undefined;

  constructor(message: string, toolId?: string) {
    super(message);
    this.name = "ToolRegistryError";
    this.toolId = toolId;
  }
}

const TOOL_ID_PATTERN = /^[a-z][a-z0-9]*(\.[a-z0-9_]+)+$/;

function assertValidDefinition(definition: ToolDefinition): void {
  const id = definition.toolId;
  if (!TOOL_ID_PATTERN.test(id)) {
    throw new ToolRegistryError(`invalid tool id "${id}"`, id);
  }
  if (definition.name.trim() === "" || definition.description.trim() === "") {
    throw new ToolRegistryError(`tool "${id}" needs a name and description`, id);
  }
  if (!Number.isInteger(definition.timeoutMs) || definition.timeoutMs <= 0) {
    throw new ToolRegistryError(`tool "${id}" has an invalid timeout`, id);
  }
  if (definition.timeoutMs > MAX_TOOL_TIMEOUT_MS) {
    throw new ToolRegistryError(
      `tool "${id}" timeout ${definition.timeoutMs}ms exceeds ${MAX_TOOL_TIMEOUT_MS}ms`,
      id,
    );
  }
  const { maxAttempts, backoffMs } = definition.retryPolicy;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > MAX_TOOL_ATTEMPTS) {
    throw new ToolRegistryError(
      `tool "${id}" retryPolicy.maxAttempts must be 1..${MAX_TOOL_ATTEMPTS}`,
      id,
    );
  }
  if (!Number.isInteger(backoffMs) || backoffMs < 0) {
    throw new ToolRegistryError(`tool "${id}" retryPolicy.backoffMs must be >= 0`, id);
  }
  const entitlements = definition.requiredPermissions.entitlements ?? [];
  const roles = definition.requiredPermissions.roles ?? [];
  if (entitlements.length === 0 && roles.length === 0) {
    // Fail closed: an unpermissioned tool is a capability everyone would hold.
    throw new ToolRegistryError(`tool "${id}" declares no permissions`, id);
  }
  if (definition.executionEnvironment !== "server") {
    throw new ToolRegistryError(`tool "${id}" must run server-side`, id);
  }
  if (definition.idempotencyPolicy !== "required" && definition.idempotencyPolicy !== "none") {
    throw new ToolRegistryError(`tool "${id}" has an invalid idempotency policy`, id);
  }
  if (definition.inputSchema === undefined || definition.outputSchema === undefined) {
    throw new ToolRegistryError(`tool "${id}" must declare both schemas`, id);
  }
}

/**
 * Builds an immutable registry. Throws on the first contract violation, and
 * separately on any duplicate id.
 */
export function createToolRegistry(
  definitions: readonly ToolDefinition[],
): ReadonlyMap<string, ToolDefinition> {
  const registry = new Map<string, ToolDefinition>();
  for (const definition of definitions) {
    assertValidDefinition(definition);
    if (registry.has(definition.toolId)) {
      throw new ToolRegistryError(
        `duplicate tool id "${definition.toolId}" registered twice`,
        definition.toolId,
      );
    }
    registry.set(definition.toolId, definition);
  }
  return registry;
}

/** Executor signature: implementations receive the *authorized* caller. */
export interface ToolExecutionContext {
  readonly caller: Caller;
  readonly orgId: string;
  readonly nowMs: number;
  readonly signal: AbortSignal;
}

export interface ToolExecutor {
  /** Receives the caller after the tool's own permissions were verified. */
  execute(input: unknown, context: ToolExecutionContext): Promise<unknown>;
}
