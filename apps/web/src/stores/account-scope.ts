"use client";

import { clearOrgCache } from "@/lib/data/cloud-cache";
import { DEFAULT_EXECUTION_MODE, useExecutionStore } from "./execution-store";
import {
  DEFAULT_CONSENTS,
  DEFAULT_RETENTION_DAYS,
  usePrivacyStore,
} from "./privacy-store";
import { PERSONAL_WORKSPACE, useShellStore } from "./shell-store";

/**
 * Account switch is a hard boundary: cached server data, workspace membership,
 * privacy consents and execution preferences are all account-scoped. Resetting
 * only the auth store (the previous behavior) leaked the prior user's
 * workspaces, plan label, privacy settings and 15–30 s of query data.
 */

export interface AccountResetDeps {
  readonly queryClient: { clear(): void };
  readonly previousOrgId?: string | null;
}

export async function resetAccountScopedState(deps: AccountResetDeps): Promise<void> {
  deps.queryClient.clear();

  useShellStore.setState({
    sidebarCollapsed: false,
    workspaces: [PERSONAL_WORKSPACE],
    activeWorkspaceId: PERSONAL_WORKSPACE.id,
  });

  usePrivacyStore.setState({
    retentionDays: DEFAULT_RETENTION_DAYS,
    consents: { ...DEFAULT_CONSENTS },
    localOnly: false,
  });

  useExecutionStore.setState({ mode: DEFAULT_EXECUTION_MODE });

  if (deps.previousOrgId !== undefined && deps.previousOrgId !== null) {
    await clearOrgCache(deps.previousOrgId);
  }
}
