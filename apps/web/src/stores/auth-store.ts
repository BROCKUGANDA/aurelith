"use client";

import { create } from "zustand";
import type { AurelithError } from "@/lib/domain/errors";
import type { AuthClaims, OrganizationMembership } from "@/lib/firebase/auth";

export type { AuthClaims, OrganizationMembership } from "@/lib/firebase/auth";

export type AuthStatus = "unconfigured" | "unknown" | "signed-out" | "signed-in";

export interface AuthUserSummary {
  readonly uid: string;
  readonly email: string | null;
  readonly displayName: string | null;
  readonly emailVerified: boolean;
}

export interface AuthSessionSnapshot {
  readonly user: AuthUserSummary;
  readonly claims: AuthClaims;
  readonly organizations: readonly OrganizationMembership[];
  readonly profileError: AurelithError | null;
}

export interface AuthState {
  status: AuthStatus;
  user: AuthUserSummary | null;
  claims: AuthClaims | null;
  organizations: readonly OrganizationMembership[];
  profileError: AurelithError | null;
  /** True once the first auth callback has resolved. */
  settled: boolean;
  /**
   * Bumped whenever the signed-in uid transitions (sign-in, sign-out, account
   * switch). Outbox rows record it so a stale pass is attributable.
   */
  sessionGeneration: number;
  markUnconfigured: () => void;
  markUnknown: () => void;
  applySession: (session: AuthSessionSnapshot) => void;
  clearSession: () => void;
  setProfileError: (error: AurelithError | null) => void;
}

/**
 * Actor id used for locally created records before (or without) an
 * authenticated session. It is deliberately opaque, never a fake UUID.
 */
export const LOCAL_ACTOR_ID = "local-owner";

export const useAuthStore = create<AuthState>()((set) => ({
  status: "unknown",
  user: null,
  claims: null,
  organizations: [],
  profileError: null,
  settled: false,
  sessionGeneration: 0,
  markUnconfigured: () =>
    set({
      status: "unconfigured",
      user: null,
      claims: null,
      organizations: [],
      profileError: null,
      settled: true,
    }),
  markUnknown: () => set({ status: "unknown", settled: false }),
  applySession: (session) =>
    set((state) => ({
      status: "signed-in",
      user: session.user,
      claims: session.claims,
      organizations: session.organizations,
      profileError: session.profileError,
      settled: true,
      sessionGeneration:
        state.user?.uid === session.user.uid ? state.sessionGeneration : state.sessionGeneration + 1,
    })),
  clearSession: () =>
    set((state) => ({
      status: "signed-out",
      user: null,
      claims: null,
      organizations: [],
      profileError: null,
      settled: true,
      sessionGeneration: state.user === null ? state.sessionGeneration : state.sessionGeneration + 1,
    })),
  setProfileError: (profileError) => set({ profileError }),
}));

export function useActorId(): string {
  return useAuthStore((state) => state.user?.uid ?? LOCAL_ACTOR_ID);
}
