"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { toAurelithError, type AurelithError } from "@/lib/domain/errors";
import { callFunction } from "@/lib/firebase/functions";
import { isFirebaseConfigured } from "@/lib/firebase/config";
import { signInWithCustomToken } from "@/lib/firebase/auth";
import { AuthCard, Divider } from "@/components/auth/auth-card";
import { ConfigRequired } from "@/components/auth/config-required";
import { ErrorState } from "@/components/ui/empty-state";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { PermissionGlyph, ShieldGlyph } from "@/components/glyphs";

interface PasswordPolicy {
  readonly allowed: boolean;
  readonly orgSlug?: string;
  readonly reason?: string;
}

interface BeginSsoResult {
  readonly authorizationUrl: string;
  readonly state: string;
  readonly expiresAtMs: number;
  readonly ttlMs: number;
}

interface CompleteSsoResult {
  readonly customToken: string;
  readonly uid: string;
  readonly orgId: string;
  readonly email: string;
  readonly domain: string;
}

/**
 * Enterprise SSO entry point. It asks the backend whether password sign-in is
 * permitted for the address, and starts the OIDC flow when the domain enforces
 * SSO. The provider redirects back here; the code exchange and ID-token
 * verification happen in `completeSsoCallback`, never in the browser.
 */
function SsoPanel() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const code = searchParams.get("code");
  const state = searchParams.get("state");
  const errorParam = searchParams.get("error");

  const [email, setEmail] = useState(searchParams.get("email") ?? "");
  const [policy, setPolicy] = useState<PasswordPolicy | null>(null);
  const [checking, setChecking] = useState(false);
  const [starting, setStarting] = useState(false);
  const [completing, setCompleting] = useState(code !== null && state !== null);
  const [error, setError] = useState<AurelithError | null>(null);

  useEffect(() => {
    if (code === null || state === null) return;
    let cancelled = false;
    const exchange = async () => {
      try {
        const result = await callFunction<{ code: string; state: string }, CompleteSsoResult>(
          "completeSsoCallback",
          { code, state },
        );
        await signInWithCustomToken(result.customToken);
        if (!cancelled) router.replace("/app");
      } catch (caught) {
        if (cancelled) return;
        setError(toAurelithError(caught, { context: { operation: "sso.complete" } }));
        setCompleting(false);
      }
    };
    void exchange();
    return () => {
      cancelled = true;
    };
  }, [code, state, router]);

  const check = async () => {
    setError(null);
    setPolicy(null);
    setChecking(true);
    try {
      const result = await callFunction<{ email: string }, PasswordPolicy>(
        "checkPasswordAuthAllowed",
        { email: email.trim() },
      );
      setPolicy(result);
    } catch (caught) {
      setError(toAurelithError(caught, { context: { operation: "sso.checkPasswordAuth" } }));
    } finally {
      setChecking(false);
    }
  };

  const startSso = async (orgSlug: string) => {
    setError(null);
    setStarting(true);
    try {
      const result = await callFunction<
        { orgSlug: string; redirectUri: string },
        BeginSsoResult
      >("beginSsoLogin", {
        orgSlug,
        redirectUri: `${window.location.origin}/auth/sso`,
      });
      window.location.assign(result.authorizationUrl);
    } catch (caught) {
      setError(toAurelithError(caught, { context: { operation: "sso.begin" } }));
      setStarting(false);
    }
  };

  if (completing) {
    return (
      <AuthCard
        title="Completing sign-in"
        description="Exchanging the authorization code and verifying the identity token with your provider."
      >
        <p className="text-body text-ink-muted" role="status">
          {error === null ? "Verifying…" : "Verification failed."}
        </p>
        {error === null ? null : <ErrorState error={error} compact />}
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="Single sign-on"
      description="Enter your work email. If your organisation enforces SSO, this page starts the OIDC flow instead of password sign-in."
      footer={
        <span>
          Password sign-in remains available at{" "}
          <Link href="/auth/sign-in" className="text-accent-ink underline-offset-4 hover:underline">
            /auth/sign-in
          </Link>
          .
        </span>
      }
    >
      {errorParam !== null ? (
        <p role="alert" className="text-caption text-danger">
          The identity provider returned an error: {errorParam}. Start again from this page.
        </p>
      ) : null}

      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void check();
        }}
      >
        <Input
          label="Work email"
          type="email"
          autoComplete="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          required
        />
        <Button type="submit" loading={checking} fullWidth leadingIcon={<PermissionGlyph size={16} />}>
          Check sign-in policy
        </Button>
      </form>

      {policy === null ? null : policy.allowed ? (
        <div className="flex flex-col gap-2 rounded-md border border-line bg-surface-secondary p-3">
          <p className="text-caption text-ink-secondary">
            Password sign-in is permitted for this address. Continue there; no SSO flow is required.
          </p>
          <Link href="/auth/sign-in">
            <Button variant="secondary" fullWidth>
              Go to password sign-in
            </Button>
          </Link>
        </div>
      ) : (
        <>
          <Divider label="enforced" />
          <div className="flex flex-col gap-2">
            <p className="flex items-start gap-2 text-caption text-ink-secondary">
              <ShieldGlyph size={14} className="mt-0.5 shrink-0" />
              <span>
                This domain enforces SSO{policy.reason === "sso_enforced" ? "" : ` (${policy.reason ?? "policy"})`}
                {policy.orgSlug === undefined ? "" : ` for ${policy.orgSlug}`}. Continue with your identity
                provider.
              </span>
            </p>
            <Button
              fullWidth
              loading={starting}
              disabled={policy.orgSlug === undefined}
              onClick={() => {
                if (policy.orgSlug !== undefined) void startSso(policy.orgSlug);
              }}
            >
              Continue with SSO
            </Button>
            {policy.orgSlug === undefined ? (
              <p className="text-caption text-danger">
                The policy response did not name an organisation, so the flow cannot start.
              </p>
            ) : null}
          </div>
        </>
      )}

      {error === null ? null : <ErrorState error={error} compact />}

      <p className="text-caption text-ink-muted">
        SAML identity providers are not supported in v1; this flow is OIDC with PKCE. The code
        exchange and token verification happen on the server.
      </p>
    </AuthCard>
  );
}

export default function SsoPage() {
  if (!isFirebaseConfigured) {
    return <ConfigRequired purpose="Enterprise SSO" />;
  }
  return (
    <Suspense fallback={<div className="h-96 animate-pulse rounded-lg bg-surface-secondary" />}>
      <SsoPanel />
    </Suspense>
  );
}
