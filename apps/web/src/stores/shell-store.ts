"use client";

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { PLAN_IDS, type PlanId } from "@/lib/domain/schemas/billing";
import { ROLES, type Role } from "@/lib/domain/schemas/identity";
import { newId } from "@/lib/utils/id";
import { browserStorage } from "@/lib/utils/storage";

export interface WorkspaceSummary {
  readonly id: string;
  readonly name: string;
  readonly planId: PlanId;
  readonly role: Role;
}

/**
 * Deterministic id so the server-rendered default workspace and the client
 * hydrated store agree on identity before any persistence happens.
 */
export const PERSONAL_WORKSPACE: WorkspaceSummary = {
  id: "00000000-0000-4000-8000-000000000000",
  name: "Personal workspace",
  planId: "starter",
  role: "owner",
};

export interface ShellState {
  sidebarCollapsed: boolean;
  workspaces: WorkspaceSummary[];
  activeWorkspaceId: string;
  toggleSidebar: () => void;
  setSidebarCollapsed: (collapsed: boolean) => void;
  setActiveWorkspace: (id: string) => void;
  createWorkspace: (name: string, planId: PlanId) => WorkspaceSummary;
}

export const useShellStore = create<ShellState>()(
  persist(
    (set, get) => ({
      sidebarCollapsed: false,
      workspaces: [PERSONAL_WORKSPACE],
      activeWorkspaceId: PERSONAL_WORKSPACE.id,
      toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
      setSidebarCollapsed: (sidebarCollapsed) => set({ sidebarCollapsed }),
      setActiveWorkspace: (activeWorkspaceId) => {
        if (get().workspaces.some((workspace) => workspace.id === activeWorkspaceId)) {
          set({ activeWorkspaceId });
        }
      },
      createWorkspace: (name, planId) => {
        const workspace: WorkspaceSummary = {
          id: newId(),
          name: name.trim(),
          planId,
          role: "owner",
        };
        set((state) => ({
          workspaces: [...state.workspaces, workspace],
          activeWorkspaceId: workspace.id,
        }));
        return workspace;
      },
    }),
    {
      name: "aurelith.shell.v1",
      version: 1,
      storage: createJSONStorage(browserStorage),
      partialize: (state) => ({
        sidebarCollapsed: state.sidebarCollapsed,
        workspaces: state.workspaces,
        activeWorkspaceId: state.activeWorkspaceId,
      }),
      merge: (persisted, current) => {
        const value = (persisted ?? {}) as Partial<ShellState>;
        const workspaces = Array.isArray(value.workspaces)
          ? value.workspaces.filter(isWorkspaceSummary)
          : current.workspaces;
        const safeWorkspaces = workspaces.length > 0 ? workspaces : current.workspaces;
        const activeWorkspaceId =
          typeof value.activeWorkspaceId === "string" &&
          safeWorkspaces.some((workspace) => workspace.id === value.activeWorkspaceId)
            ? value.activeWorkspaceId
            : (safeWorkspaces[0]?.id ?? PERSONAL_WORKSPACE.id);

        return {
          ...current,
          sidebarCollapsed: value.sidebarCollapsed === true,
          workspaces: safeWorkspaces,
          activeWorkspaceId,
        };
      },
    },
  ),
);

function isWorkspaceSummary(value: unknown): value is WorkspaceSummary {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.name === "string" &&
    PLAN_IDS.includes(candidate.planId as PlanId) &&
    ROLES.includes(candidate.role as Role)
  );
}

export function useActiveWorkspace(): WorkspaceSummary {
  return useShellStore((state) => {
    const found = state.workspaces.find((workspace) => workspace.id === state.activeWorkspaceId);
    return found ?? PERSONAL_WORKSPACE;
  });
}
