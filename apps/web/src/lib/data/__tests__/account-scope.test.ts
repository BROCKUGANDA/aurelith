import { describe, expect, it, vi } from "vitest";
import { resetAccountScopedState } from "@/stores/account-scope";
import { useExecutionStore } from "@/stores/execution-store";
import { usePrivacyStore } from "@/stores/privacy-store";
import { PERSONAL_WORKSPACE, useShellStore } from "@/stores/shell-store";

describe("account switch clears every persisted account-scoped store", () => {
  it("wipes workspaces, privacy and execution state and clears the query cache", async () => {
    useShellStore.setState({
      sidebarCollapsed: true,
      workspaces: [
        { ...PERSONAL_WORKSPACE, id: "old-workspace", name: "Prior user's org", planId: "pro" },
      ],
      activeWorkspaceId: "old-workspace",
    });
    usePrivacyStore.setState({
      retentionDays: 365,
      consents: { analytics: true, personalization: true, crossBorderTransfer: true },
      localOnly: true,
    });
    useExecutionStore.setState({ mode: "local" });

    const clear = vi.fn();
    await resetAccountScopedState({
      queryClient: { clear },
      previousOrgId: "old-workspace",
    });

    expect(clear).toHaveBeenCalledTimes(1);

    const shell = useShellStore.getState();
    expect(shell.workspaces).toEqual([PERSONAL_WORKSPACE]);
    expect(shell.activeWorkspaceId).toBe(PERSONAL_WORKSPACE.id);
    expect(shell.sidebarCollapsed).toBe(false);

    const privacy = usePrivacyStore.getState();
    expect(privacy.retentionDays).toBe(90);
    expect(privacy.consents).toEqual({
      analytics: false,
      personalization: false,
      crossBorderTransfer: false,
    });
    expect(privacy.localOnly).toBe(false);

    expect(useExecutionStore.getState().mode).toBe("hybrid");
  });

  it("still clears caches when no previous org is known", async () => {
    const clear = vi.fn();
    await resetAccountScopedState({ queryClient: { clear } });
    expect(clear).toHaveBeenCalledTimes(1);
  });
});
