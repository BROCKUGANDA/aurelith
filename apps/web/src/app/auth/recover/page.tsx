"use client";

import { useState } from "react";
import Link from "next/link";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { CheckGlyph } from "@/components/glyphs";
import { toAurelithError, type AurelithError } from "@/lib/domain/errors";
import { recoverSchema, type RecoverValues } from "@/lib/auth/schemas";
import { isFirebaseConfigured } from "@/lib/firebase/config";
import { useAuth } from "@/lib/hooks/use-auth";
import { AuthCard } from "@/components/auth/auth-card";
import { ConfigRequired } from "@/components/auth/config-required";
import { ErrorState } from "@/components/ui/empty-state";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";

export default function RecoverPage() {
  const { sendReset } = useAuth();
  const [formError, setFormError] = useState<AurelithError | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);

  const form = useForm<RecoverValues>({
    resolver: zodResolver(recoverSchema),
    defaultValues: { email: "" },
  });

  const onSubmit = form.handleSubmit(async (values) => {
    setFormError(null);
    try {
      await sendReset(values.email);
      setSentTo(values.email);
    } catch (error) {
      setFormError(toAurelithError(error, { context: { operation: "auth.sendReset" } }));
    }
  });

  if (!isFirebaseConfigured) {
    return <ConfigRequired purpose="Password recovery" />;
  }

  return (
    <AuthCard
      title="Recover access"
      description="We send a reset link through Firebase Authentication. The response is identical whether or not an account exists, which is deliberate."
      footer={
        <span className="flex flex-wrap items-center gap-1">
          Remembered it?
          <Link href="/auth/sign-in" className="text-accent-ink underline-offset-4 hover:underline">
            Sign in
          </Link>
        </span>
      }
    >
      {formError === null ? null : <ErrorState error={formError} compact />}

      {sentTo === null ? (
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
          <Button type="submit" loading={form.formState.isSubmitting} fullWidth>
            Send reset link
          </Button>
        </form>
      ) : (
        <div className="flex flex-col gap-3 rounded-md border border-[var(--color-state-success-border)] bg-[var(--color-state-success-surface)] p-3">
          <p className="flex items-center gap-2 text-body text-ink">
            <CheckGlyph size={16} className="text-[var(--color-state-success)]" />
            Reset request submitted
          </p>
          <p className="text-caption text-ink-secondary">
            If an account exists for {sentTo}, a reset link is on its way. Check the spam folder
            before requesting another.
          </p>
          <Button variant="secondary" size="sm" onClick={() => setSentTo(null)}>
            Use a different address
          </Button>
        </div>
      )}
    </AuthCard>
  );
}
