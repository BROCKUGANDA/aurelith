"use client";

import { useCallback, useEffect, useMemo, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { User } from "firebase/auth";
import {
  loadSession,
  reloadCurrentUser,
  sendPasswordReset,
  sendVerificationEmail,
  signInWithEmail,
  signInWithGoogle,
  signOutUser,
  signUpWithEmail,
  subscribeToAuth,
  type AuthSession,
} from "@/lib/firebase/auth";
import { isFirebaseConfigured } from "@/lib/firebase/config";
import { toAurelithError, type AurelithError } from "@/lib/domain/errors";
import {
  useAuthStore,
  type AuthClaims,
  type AuthSessionSnapshot,
  type AuthStatus,
  type AuthUserSummary,
  type OrganizationMembership,
} from "@/stores/auth-store";
import { useShellStore } from "@/stores/shell-store";
import { resetAccountScopedState } from "@/stores/account-scope";

function summarize(user: User): AuthUserSummary {
  return {
    uid: user.uid,
    email: user.email,
    displayName: user.displayName,
    emailVerified: user.emailVerified,
  };
}

function toSnapshot(session: AuthSession): AuthSessionSnapshot {
  return {
    user: summarize(session.user),
    claims: session.claims,
    organizations: session.organizations,
    profileError: session.profileError,
  };
}

export interface UseAuthResult {
  readonly status: AuthStatus;
  readonly user: AuthUserSummary | null;
  readonly claims: AuthClaims | null;
  readonly organizations: readonly OrganizationMembership[];
  readonly profileError: AurelithError | null;
  readonly settled: boolean;
  readonly isAuthenticated: boolean;
  readonly signIn: (email: string, password: string) => Promise<void>;
  readonly signUp: (email: string, password: string, displayName: string) => Promise<void>;
  readonly signInWithGoogle: () => Promise<void>;
  readonly signOut: () => Promise<void>;
  readonly sendReset: (email: string) => Promise<void>;
  readonly sendVerification: () => Promise<void>;
  readonly reload: () => Promise<boolean>;
  readonly refreshSession: () => Promise<void>;
}

/**
 * Auth surface for components. `refreshSession` re-reads the token, profile and
 * organizations — used after email verification or a claims change.
 */
export function useAuth(): UseAuthResult {
  const status = useAuthStore((state) => state.status);
  const user = useAuthStore((state) => state.user);
  const claims = useAuthStore((state) => state.claims);
  const organizations = useAuthStore((state) => state.organizations);
  const profileError = useAuthStore((state) => state.profileError);
  const settled = useAuthStore((state) => state.settled);
  const applySession = useAuthStore((state) => state.applySession);
  const clearSession = useAuthStore((state) => state.clearSession);
  const setProfileError = useAuthStore((state) => state.setProfileError);

  const refreshSession = useCallback(async () => {
    const current = await reloadCurrentUser();
    if (current === null) {
      clearSession();
      return;
    }
    try {
      const session = await loadSession(current);
      applySession(toSnapshot(session));
    } catch (error) {
      setProfileError(toAurelithError(error, { context: { operation: "auth.refreshSession" } }));
    }
  }, [applySession, clearSession, setProfileError]);

  const signIn = useCallback(
    async (email: string, password: string) => {
      const signedIn = await signInWithEmail(email, password);
      const session = await loadSession(signedIn);
      applySession(toSnapshot(session));
    },
    [applySession],
  );

  const signUp = useCallback(
    async (email: string, password: string, displayName: string) => {
      const created = await signUpWithEmail(email, password, displayName);
      const session = await loadSession(created);
      applySession(toSnapshot(session));
    },
    [applySession],
  );

  const google = useCallback(async () => {
    const signedIn = await signInWithGoogle();
    const session = await loadSession(signedIn);
    applySession(toSnapshot(session));
  }, [applySession]);

  const signOut = useCallback(async () => {
    await signOutUser();
    clearSession();
  }, [clearSession]);

  const reload = useCallback(async () => {
    await refreshSession();
    const current = useAuthStore.getState().user;
    return current?.emailVerified === true;
  }, [refreshSession]);

  return useMemo(
    () => ({
      status,
      user,
      claims,
      organizations,
      profileError,
      settled,
      isAuthenticated: status === "signed-in",
      signIn,
      signUp,
      signInWithGoogle: google,
      signOut,
      sendReset: sendPasswordReset,
      sendVerification: sendVerificationEmail,
      reload,
      refreshSession,
    }),
    [
      claims,
      google,
      organizations,
      profileError,
      refreshSession,
      reload,
      settled,
      signIn,
      signOut,
      signUp,
      status,
      user,
    ],
  );
}

/**
 * Provider: subscribes to Firebase Auth once and keeps the store in sync. Without
 * configuration it reports `unconfigured` — a supported local-demo state, never a
 * simulated session.
 */
export function AuthProvider({ children }: { children: React.ReactNode }) {
  const markUnconfigured = useAuthStore((state) => state.markUnconfigured);
  const applySession = useAuthStore((state) => state.applySession);
  const clearSession = useAuthStore((state) => state.clearSession);
  const setProfileError = useAuthStore((state) => state.setProfileError);
  const uid = useAuthStore((state) => state.user?.uid ?? null);
  const queryClient = useQueryClient();
  const generation = useRef(0);
  const previousUid = useRef<string | null | undefined>(undefined);

  // Account boundary: a uid change (sign-in, sign-out, switch) clears the query
  // cache and resets every persisted account-scoped store. `undefined` is the
  // initial mount, which must not wipe the just-hydrated state.
  useEffect(() => {
    const previous = previousUid.current;
    previousUid.current = uid;
    if (previous === undefined || previous === uid) return;
    const previousOrgId = useShellStore.getState().activeWorkspaceId;
    void resetAccountScopedState({ queryClient, previousOrgId });
  }, [uid, queryClient]);

  useEffect(() => {
    if (!isFirebaseConfigured) {
      markUnconfigured();
      return;
    }

    const currentGeneration = generation.current + 1;
    generation.current = currentGeneration;

    let unsubscribe: (() => void) | null = null;
    try {
      unsubscribe = subscribeToAuth(
        (user) => {
          if (user === null) {
            clearSession();
            return;
          }
          void loadSession(user)
            .then((session) => {
              if (generation.current !== currentGeneration) return;
              applySession(toSnapshot(session));
            })
            .catch((error: unknown) => {
              if (generation.current !== currentGeneration) return;
              setProfileError(
                toAurelithError(error, { context: { operation: "auth.provider" } }),
              );
            });
        },
        (error) => {
          setProfileError(error);
        },
      );
    } catch (error) {
      console.warn("[aurelith] Firebase Auth could not initialise", error);
      markUnconfigured();
    }

    return () => {
      unsubscribe?.();
    };
  }, [applySession, clearSession, markUnconfigured, setProfileError]);

  return children;
}
