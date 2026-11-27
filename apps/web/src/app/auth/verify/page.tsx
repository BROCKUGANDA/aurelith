"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckGlyph, PermissionGlyph } from "@/components/glyphs";
import { toAurelithError, type AurelithError } from "@/lib/domain/errors";
import { isFirebaseConfigured } from "@/lib/firebase/config";
import { useAuth } from "@/lib/hooks/use-auth";
import { AuthCard } from "@/components/auth/auth-card";
import { ConfigRequired } from "@/components/auth/config-required";
import { ErrorState } from "@/components/ui/empty-state";
import { Button } from "@/components/ui/button";
import { formatRelativeTime } from "@/lib/utils/date";

const RESEND_COOLDOWN_MS = 60_000;

export default function VerifyPage() {
  const router = useRouter();
  const { user, status, settled, sendVerification, reload } = useAuth();
  const [busy, setBusy] = useState<"resend" | "check" | null>(null);
  const [error, setError] = useState<AurelithError | null>(null);
  const [sentAt, setSentAt] = useState<string | null>(null);
  const [checkResult, setCheckResult] = useState<"verified" | "pending" | null>(null);
  const [coolingDown, setCoolingDown] = useState(false);
  const cooldownTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(
    () => () => {
      clearTimeout(cooldownTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (isFirebaseConfigured && settled && status === "signed-out") {
      router.replace("/auth/sign-in?next=%2Fauth%2Fverify");
    }
  }, [router, settled, status]);

  if (!isFirebaseConfigured) {
    return <ConfigRequired purpose="Email verification" />;
  }

  if (user === null) {
    return (
      <AuthCard
        title="Verify your email"
        description="A session is required to verify an address."
        footer={
          <Link href="/auth/sign-in" className="text-accent-ink underline-offset-4 hover:underline">
            Sign in
          </Link>
        }
      >
        <p className="text-body text-ink-muted">Sign in first, then return to this page.</p>
      </AuthCard>
    );
  }

  if (user.emailVerified) {
    return (
      <AuthCard title="Email verified" description="Your account is ready.">
        <p className="flex items-center gap-2 text-body text-ink">
          <CheckGlyph size={16} className="text-[var(--color-state-success)]" />
          {user.email ?? "This address"} is verified.
        </p>
        <Button onClick={() => router.replace("/app")}>Continue to workspace</Button>
      </AuthCard>
    );
  }

  const resend = async () => {
    setError(null);
    setBusy("resend");
    try {
      await sendVerification();
      setSentAt(new Date().toISOString());
      setCheckResult(null);
      setCoolingDown(true);
      clearTimeout(cooldownTimer.current);
      cooldownTimer.current = setTimeout(() => setCoolingDown(false), RESEND_COOLDOWN_MS);
    } catch (cause) {
      setError(toAurelithError(cause, { context: { operation: "auth.verify.resend" } }));
    } finally {
      setBusy(null);
    }
  };

  const check = async () => {
    setError(null);
    setBusy("check");
    try {
      const verified = await reload();
      setCheckResult(verified ? "verified" : "pending");
      if (verified) router.replace("/app");
    } catch (cause) {
      setError(toAurelithError(cause, { context: { operation: "auth.verify.reload" } }));
    } finally {
      setBusy(null);
    }
  };

  return (
    <AuthCard
      title="Verify your email"
      description={`We sent a verification link to ${user.email ?? "your address"}. Open it, then check again.`}
      footer={
        <Link href="/app" className="text-accent-ink underline-offset-4 hover:underline">
          Continue to workspace (verification required)
        </Link>
      }
    >
      {error === null ? null : <ErrorState error={error} compact />}

      {checkResult === "pending" ? (
        <p role="status" className="rounded-sm border border-line bg-surface-secondary p-2.5 text-caption text-ink-secondary">
          Firebase still reports the address as unverified. Mail can take a minute; the link may also
          be in spam.
        </p>
      ) : null}

      <div className="flex flex-col gap-2">
        <Button
          onClick={() => void check()}
          loading={busy === "check"}
          leadingIcon={<CheckGlyph size={16} />}
        >
          I have verified — check again
        </Button>
        <Button
          variant="secondary"
          onClick={() => void resend()}
          loading={busy === "resend"}
          disabled={coolingDown}
          leadingIcon={<PermissionGlyph size={16} />}
        >
          Resend verification email
        </Button>
      </div>

      <p className="text-caption text-ink-muted">
        {sentAt === null
          ? "A resend starts a 60-second cooldown to protect the mail quota."
          : `Last requested ${formatRelativeTime(sentAt)}. ${coolingDown ? "Resend disabled during the local cooldown." : "A new request is allowed."} Firebase also rate-limits sends.`}
      </p>
    </AuthCard>
  );
}
