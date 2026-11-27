"use client";

import { useEffect, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { doc, getDoc } from "firebase/firestore";
import { z } from "zod";
import { LocalInferenceGlyph, LockGlyph, PermissionGlyph } from "@/components/glyphs";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { LoadingEmblem } from "@/components/brand/LoadingEmblem";
import { useAuth } from "@/lib/hooks/use-auth";
import { useMounted } from "@/lib/hooks/use-mounted";
import { isFirebaseConfigured, MISSING_FIREBASE_ENV_KEYS } from "@/lib/firebase/config";
import { getFirestoreDb } from "@/lib/firebase/firestore";
import { useOrgContext } from "@/lib/data/hooks";
import { toAurelithError } from "@/lib/domain/errors";

function GateFrame({ children }: { children: ReactNode }) {
  return <div className="mx-auto w-full max-w-lg py-16">{children}</div>;
}
const publishedMfaPolicySchema = z.object({
  enabled: z.literal(true),
  requireMfa: z.literal(true),
}).passthrough();

function MfaRequired() {
  return (
    <GateFrame>
      <Card>
        <CardHeader>
          <CardTitle as="h1">Second-factor verification required</CardTitle>
          <CardDescription>
            This organization requires a recent MFA-backed sign-in before workspace content or callables can be used.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Link href="/auth/mfa" className="text-accent-ink underline-offset-4 hover:underline">
            Enroll or reauthenticate with your authenticator
          </Link>
        </CardContent>
      </Card>
    </GateFrame>
  );
}


function SignInRequired({ nextPath }: { nextPath: string }) {
  const router = useRouter();

  useEffect(() => {
    // Keep the intended route so sign-in returns the user to it.
    router.prefetch(`/auth/sign-in?next=${encodeURIComponent(nextPath)}`);
  }, [nextPath, router]);

  return (
    <GateFrame>
      <Card>
        <CardHeader>
          <span className="mb-1 flex size-9 items-center justify-center rounded-md border border-line bg-surface-secondary text-ink-muted">
            <LockGlyph size={18} />
          </span>
          <CardTitle>Sign-in required</CardTitle>
          <CardDescription>
            This workspace is configured with Firebase, so workspace routes require an authenticated
            session. Nothing on this page was loaded.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <Button
            onClick={() => router.replace(`/auth/sign-in?next=${encodeURIComponent(nextPath)}`)}
            leadingIcon={<PermissionGlyph size={16} />}
          >
            Sign in
          </Button>
          <p className="text-caption text-ink-muted">
            Local records already on this device stay on this device; signing in does not upload
            them.
          </p>
        </CardContent>
      </Card>
    </GateFrame>
  );
}

function VerifyEmailRequired({ email }: { email: string | null }) {
  return (
    <GateFrame>
      <Card>
        <CardHeader>
          <CardTitle>Verify your email</CardTitle>
          <CardDescription>
            {email === null
              ? "Your account still needs email verification."
              : `${email} has not been verified yet.`}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <Link href="/auth/verify">
            <Button fullWidth>Open verification</Button>
          </Link>
          <p className="text-caption text-ink-muted">
            Verification keeps password resets and workspace invitations deliverable.
          </p>
        </CardContent>
      </Card>
    </GateFrame>
  );
}

/**
 * Route protection for /app/*.
 *
 * - Firebase unconfigured → children render in an explicitly labelled local demo
 *   mode. It is never presented as an authenticated session.
 * - Configured but signed out → hard gate with a sign-in path.
 * - Signed in but unverified → verification gate.
 */
export function AuthGate({ children }: { children: ReactNode }) {
  const mounted = useMounted();
  const pathname = usePathname();
  const { status, settled, user, claims, profileError } = useAuth();
  const { context } = useOrgContext();
  const mfaPolicy = useQuery({
    queryKey: ["org", context?.orgId ?? "none", "mfa-policy"],
    enabled: isFirebaseConfigured && status === "signed-in" && context !== null,
    staleTime: 0,
    queryFn: async () => {
      if (context === null) return false;
      const snap = await getDoc(doc(
        getFirestoreDb(),
        "organizations",
        context.orgId,
        "policy",
        "current",
      ));
      const published = snap.data()?.["publishedPolicy"];
      return publishedMfaPolicySchema.safeParse(published).success;
    },
  });
  if (!isFirebaseConfigured) {
    return (
      <>
        <div className="border-b border-[var(--color-state-warning-border)] bg-[var(--color-state-warning-surface)] px-4 py-2 text-caption text-ink">
          <strong className="font-medium">Local demo mode</strong> — not authenticated. Firebase is
          not configured ({MISSING_FIREBASE_ENV_KEYS.length} keys missing), so records live only in
          this browser.
        </div>
        {children}
      </>
    );
  }

  if (!mounted || !settled || status === "unknown") {
    return (
      <GateFrame>
        <div className="flex flex-col items-center gap-3 text-center">
          <LoadingEmblem size={56} label="Restoring session" />
          <p className="text-caption text-ink-muted">Restoring your session…</p>
          <Skeleton className="h-2 w-40" />
        </div>
      </GateFrame>
    );
  }

  if (status !== "signed-in" || user === null) {
    return <SignInRequired nextPath={pathname} />;
  }

  if (!user.emailVerified) {
    return <VerifyEmailRequired email={user.email} />;
  }

  if (context !== null && mfaPolicy.isLoading) {
    return <GateFrame><Skeleton className="h-40" /></GateFrame>;
  }

  if (context !== null && mfaPolicy.error !== null) {
    return (
      <GateFrame>
        <ErrorState
          error={toAurelithError(mfaPolicy.error, { context: { operation: "auth.mfa_policy" } })}
          onRetry={() => void mfaPolicy.refetch()}
        />
      </GateFrame>
    );
  }

  if (context !== null && mfaPolicy.data === true && claims?.mfa !== true) {
    return <MfaRequired />;
  }
  return (
    <>
      {profileError === null ? null : (
        <div className="border-b border-[var(--color-state-warning-border)] bg-[var(--color-state-warning-surface)] px-4 py-3">
          <ErrorState error={profileError} compact />
          <p className="mt-2 flex items-center gap-1.5 text-caption text-ink-muted">
            <LocalInferenceGlyph size={12} />
            Workspace data is unavailable until this resolves; local records still work.
          </p>
        </div>
      )}
      {children}
    </>
  );
}
