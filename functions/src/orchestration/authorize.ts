/**
 * Tool authorization.
 *
 * The single decision point for "may this caller run this tool with this input".
 * Nothing upstream — not a model, not the caller's own claims — is trusted:
 * input is validated against the tool's zod schema, the org scope must resolve to
 * a real active membership, and every declared entitlement is read from
 * Firestore for that scope.
 *
 * Decisions are values, not exceptions, so the runtime can log a denial as a
 * step and stop without unwinding through unrelated state.
 */

import {
  findActiveEntitlement,
  hasAnyRole,
  type AuthzDataSource,
  type Caller,
} from "../lib/authz";
import type { ToolDefinition } from "./tool-registry";

export type AuthorizeDecision =
  | {
      readonly decision: "ALLOWED";
      readonly tool: ToolDefinition;
      /** Schema-parsed input — the only input the runtime may use. */
      readonly input: { readonly [key: string]: unknown };
    }
  | {
      readonly decision: "DENIED";
      readonly code: "AGENT_PERMISSION_DENIED";
      readonly reason: string;
      readonly diagnostics: Readonly<Record<string, string | number | boolean>>;
    };

export interface AuthorizeDeps {
  readonly registry: ReadonlyMap<string, ToolDefinition>;
  readonly authz: AuthzDataSource;
}

function deny(
  reason: string,
  diagnostics: Readonly<Record<string, string | number | boolean>> = {},
): AuthorizeDecision {
  return { decision: "DENIED", code: "AGENT_PERMISSION_DENIED", reason, diagnostics };
}

/** Pulls the org scope out of schema-parsed input without trusting raw data. */
export function resolveOrgScope(
  input: { readonly [key: string]: unknown },
): string | undefined {
  const orgId = input["orgId"];
  return typeof orgId === "string" && orgId.trim() !== "" ? orgId : undefined;
}

export async function authorizeToolCall(
  deps: AuthorizeDeps,
  caller: Caller,
  toolId: string,
  rawInput: unknown,
  nowMs: number,
): Promise<AuthorizeDecision> {
  const tool = deps.registry.get(toolId);
  if (tool === undefined) {
    // Unregistered tools do not exist as capabilities, whatever the caller says.
    return deny("unknown_tool", { toolId });
  }

  const parsed = tool.inputSchema.safeParse(rawInput);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return deny("invalid_input", {
      toolId,
      field: first?.path.join(".") || "(root)",
      problem: first?.message ?? "invalid",
    });
  }
  const input = parsed.data as { readonly [key: string]: unknown };

  const orgId = resolveOrgScope(input);
  if (orgId === undefined) {
    // Every builtin tool is org-scoped; a missing scope is a denial, not an
    // implicit "personal" fallback.
    return deny("missing_org_scope", { toolId });
  }

  // Active membership first: a browser-supplied org id alone authorizes nothing.
  const membership = caller.memberships.get(orgId);
  if (membership === undefined) {
    return deny("not_a_member", { toolId, orgId });
  }

  const requiredRoles = tool.requiredPermissions.roles ?? [];
  if (requiredRoles.length > 0 && !hasAnyRole(caller, orgId, requiredRoles)) {
    return deny("insufficient_role", {
      toolId,
      orgId,
      requiredRoles: requiredRoles.join("|"),
    });
  }

  const requiredEntitlements = tool.requiredPermissions.entitlements ?? [];
  if (requiredEntitlements.length > 0) {
    const records = await deps.authz.getEntitlementsForOrg(orgId);
    for (const key of requiredEntitlements) {
      const active = findActiveEntitlement(records, { key, units: 1 }, nowMs);
      if (active === undefined) {
        return deny("missing_entitlement", { toolId, orgId, key });
      }
    }
  }

  return { decision: "ALLOWED", tool, input };
}
