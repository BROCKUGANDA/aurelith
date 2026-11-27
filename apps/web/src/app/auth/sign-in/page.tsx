"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toAurelithError, type AurelithError } from "@/lib/domain/errors";
import { signInSchema, type SignInValues } from "@/lib/auth/schemas";
import { callFunction } from "@/lib/firebase/functions";
import { isFirebaseConfigured } from "@/lib/firebase/config";
import { interpretPasswordPolicy, type PasswordGate, type PasswordPolicyResponse } from "./password-policy";
import { useAuth } from "@/lib/hooks/use-auth";
import { AuthCard, Divider } from "@/components/auth/auth-card";
import { ConfigRequired } from "@/components/auth/config-required";
import { ErrorState } from "@/components/ui/empty-state";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { PermissionGlyph } from "@/components/glyphs";

function SignInForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { signIn, signInWithGoogle } = useAuth();
  const [formError, setFormError] = useState<AurelithError | null>(null);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [ssoGate, setSsoGate] = useState<PasswordGate | null>(null);
  const [blockedEmail, setBlockedEmail] = useState("");
  const [policyWarning, setPolicyWarning] = useState<string | null>(null);

  const nextParam = searchParams.get("next");
  const nextPath = nextParam !== null && nextParam.startsWith("/") ? nextParam : "/app";

  const form = useForm<SignInValues>({
    resolver: zodResolver(signInSchema),
    defaultValues: { email: "", password: "" },
  });

  const onSubmit = form.handleSubmit(async (values) => {
    setFormError(null);
    setPolicyWarning(null);
    const email = values.email.trim();

    // Ask the backend before attempting a password. An enforced domain must not
    // be offered password sign-in at all; a failed check is surfaced honestly
    // and the attempt proceeds because the server remains authoritative.
    let gate: PasswordGate = { kind: "allow" };
    try {
      const response = await callFunction<{ email: string }, PasswordPolicyResponse>(
        "checkPasswordAuthAllowed",
        { email },
      );
      gate = interpretPasswordPolicy(response);
    } catch (error) {
      gate = {
        kind: "unchecked",
        reason: toAurelithError(error, { context: { operation: "auth.passwordPolicy" } })
          .definition.explanation,
      };
    }

    if (gate.kind === "sso") {
      setBlockedEmail(email);
      setSsoGate(gate);
      return;
    }
    if (gate.kind === "unchecked") {
      setPolicyWarning(
        `The SSO policy for this domain could not be checked (${gate.reason}). Continuing with password sign-in; the server remains authoritative.`,
      );
    }

    try {
      await signIn(email, values.password);
      router.replace(nextPath);
    } catch (error) {
      setFormError(toAurelithError(error, { context: { operation: "auth.signIn" } }));
    }
  });

  const onGoogle = async () => {
    setFormError(null);
    setGoogleBusy(true);
    try {
      await signInWithGoogle();
      router.replace(nextPath);
    } catch (error) {
      setFormError(toAurelithError(error, { context: { operation: "auth.google" } }));
    } finally {
      setGoogleBusy(false);
    }
  };

  return (
    <AuthCard
      title="Sign in"
      description="Email and password, or continue with Google. Sessions are managed by Firebase Authentication."
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Link href="/auth/recover" className="text-accent-ink underline-offset-4 hover:underline">
            Forgot password?
          </Link>
          <Link href="/auth/sign-up" className="text-accent-ink underline-offset-4 hover:underline">
            Create an account
          </Link>
        </div>
      }
    >
      {formError === null ? null : <ErrorState error={formError} compact />}

      {ssoGate?.kind === "sso" ? (
        <div className="flex flex-col gap-3">
          <div
            role="status"
            className="flex flex-col gap-1 rounded-md border border-line bg-surface-secondary p-3"
          >
            <p className="text-body font-medium text-ink">Single sign-on required</p>
            <p className="text-caption text-ink-secondary">
              This domain enforces SSO
              {ssoGate.orgSlug === null ? "" : ` for ${ssoGate.orgSlug}`}. Password sign-in is
              refused for <span className="font-mono">{blockedEmail}</span>; continue with your
              organisation&apos;s identity provider.
            </p>
            <p className="text-caption text-ink-muted">
              The check runs here before any password is sent. The server-side control is the
              custom-token-only SSO path plus verified domain claims; a client that bypasses this
              notice can still reach the identity provider&apos;s password endpoint, which is a known
              residual risk.
            </p>
          </div>
          <Link href={`/auth/sso?email=${encodeURIComponent(blockedEmail)}`}>
            <Button fullWidth leadingIcon={<PermissionGlyph size={16} />}>
              Continue with SSO
            </Button>
          </Link>
          <Button
            variant="ghost"
            fullWidth
            onClick={() => {
              setSsoGate(null);
              setBlockedEmail("");
            }}
          >
            Use a different email
          </Button>
        </div>
      ) : (
        <>
          {policyWarning === null ? null : (
            <p
              role="status"
              className="rounded-md border border-[var(--color-state-warning-border)] bg-[var(--color-state-warning-surface)] p-3 text-caption text-ink-secondary"
            >
              {policyWarning}
            </p>
          )}

          <form
            className="flex flex-col gap-4"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void onSubmit();
            }}
          >
            <Input
              label="Email"
              type="email"
              autoComplete="email"
              required
              {...form.register("email")}
              {...(form.formState.errors.email === undefined
                ? {}
                : { error: form.formState.errors.email.message })}
            />
            <Input
              label="Password"
              type="password"
              autoComplete="current-password"
              required
              {...form.register("password")}
              {...(form.formState.errors.password === undefined
                ? {}
                : { error: form.formState.errors.password.message })}
            />
            <Button
              type="submit"
              loading={form.formState.isSubmitting}
              fullWidth
              leadingIcon={<PermissionGlyph size={16} />}
            >
              Sign in
            </Button>
          </form>

          <Divider label="or" />

          <Button variant="secondary" fullWidth loading={googleBusy} onClick={() => void onGoogle()}>
            Continue with Google
          </Button>
        </>
      )}

      <p className="text-caption text-ink-muted">
        Second-factor challenges are reported as <code className="font-mono">MFA_REQUIRED</code>; see{" "}
        <Link href="/auth/mfa" className="text-accent-ink underline-offset-4 hover:underline">
          MFA status
        </Link>
        .
      </p>
    </AuthCard>
  );
}

export default function SignInPage() {
  if (!isFirebaseConfigured) {
    return <ConfigRequired purpose="Sign-in" />;
  }
  return (
    <Suspense fallback={<div className="h-96 animate-pulse rounded-lg bg-surface-secondary" />}>
      <SignInForm />
    </Suspense>
  );
}
