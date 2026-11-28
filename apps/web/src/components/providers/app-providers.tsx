"use client";

import { useEffect, useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ErrorBoundary, type FallbackProps } from "react-error-boundary";
import { RefreshCw } from "lucide-react";
import { toAurelithError } from "@/lib/domain/errors";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/empty-state";
import { ToastProvider } from "@/components/ui/toast";
import { AuthProvider } from "@/lib/hooks/use-auth";
 import { useOrgContext } from "@/lib/data/hooks";
 import { installOutboxReplay, replayOutbox } from "@/lib/data/outbox";
 import { replayWrite } from "@/lib/data/firestore-io";
 import { isFirebaseConfigured } from "@/lib/firebase/config";
 import { refreshRemoteConfig, watchRemoteConfig } from "@/lib/config/remote-config";
import { useAuthStore } from "@/stores/auth-store";
import { ThemeProvider } from "./theme-provider";

/**
 * Replays the offline outbox once per mount and on every reconnect, scoped to
 * the active org and signed-in actor. Outside a configured org context replay
 * is a no-op: a queued write must never run under a different account.
 */
function OutboxReplayBridge() {
  const { context } = useOrgContext();
  const orgId = context?.orgId ?? null;
   const actorUid = context?.actorUid ?? null;
  const sessionGeneration = useAuthStore((state) => state.sessionGeneration);
 
   useEffect(() => {
     if (!isFirebaseConfigured || orgId === null || actorUid === null) return;
    const scope = { orgId, actorUid, sessionGeneration, consumer: "firestore" as const };
     void replayOutbox({ write: replayWrite, ...scope });
     return installOutboxReplay(replayWrite, scope);
  }, [orgId, actorUid, sessionGeneration]);

  return null;
}

function RemoteConfigBridge() {
  useEffect(() => {
    const unsubscribe = watchRemoteConfig();
    void refreshRemoteConfig().catch((error: unknown) => {
      console.warn(JSON.stringify({
        severity: "WARNING",
        message: "remote_config_refresh_failed",
        error: error instanceof Error ? error.message : typeof error,
      }));
    });
    return unsubscribe;
  }, []);
  return null;
}

function GlobalErrorFallback({ error, resetErrorBoundary }: FallbackProps) {
  const normalized = toAurelithError(error, { context: { boundary: "global" } });

  return (
    <div className="flex min-h-dvh items-center justify-center p-6">
      <div className="w-full max-w-lg">
        <ErrorState
          error={normalized}
          onRetry={() => {
            resetErrorBoundary();
          }}
        />
        <div className="mt-3 flex justify-end">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => window.location.reload()}
            leadingIcon={<RefreshCw aria-hidden="true" className="size-4" />}
          >
            Reload application
          </Button>
        </div>
      </div>
    </div>
  );
}

export function AppProviders({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 30_000,
            retry: 1,
            refetchOnWindowFocus: false,
          },
        },
      }),
  );

  return (
    <ErrorBoundary
      FallbackComponent={GlobalErrorFallback}
      onError={(error, info) => {
        console.error("[aurelith] unhandled render error", error, info.componentStack);
      }}
    >
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <AuthProvider>
            <OutboxReplayBridge />
            <RemoteConfigBridge />
            <ToastProvider>{children}</ToastProvider>
          </AuthProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}
