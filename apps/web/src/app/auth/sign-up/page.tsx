"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toAurelithError, type AurelithError } from "@/lib/domain/errors";
import { passwordGuidance, signUpSchema, type SignUpValues } from "@/lib/auth/schemas";
import { isFirebaseConfigured } from "@/lib/firebase/config";
import { useAuth } from "@/lib/hooks/use-auth";
import { AuthCard } from "@/components/auth/auth-card";
import { ConfigRequired } from "@/components/auth/config-required";
import { ErrorState } from "@/components/ui/empty-state";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";

export default function SignUpPage() {
  const router = useRouter();
  const { signUp } = useAuth();
  const [formError, setFormError] = useState<AurelithError | null>(null);

  const form = useForm<SignUpValues>({
    resolver: zodResolver(signUpSchema),
    defaultValues: { displayName: "", email: "", password: "", confirmPassword: "" },
  });

  const password = useWatch({ control: form.control, name: "password" }) ?? "";
  const hints = password.length === 0 ? [] : passwordGuidance(password);

  const onSubmit = form.handleSubmit(async (values) => {
    setFormError(null);
    try {
      await signUp(values.email, values.password, values.displayName);
      router.replace("/auth/verify");
    } catch (error) {
      setFormError(toAurelithError(error, { context: { operation: "auth.signUp" } }));
    }
  });

  if (!isFirebaseConfigured) {
    return <ConfigRequired purpose="Account creation" />;
  }

  return (
    <AuthCard
      title="Create account"
      description="One account can belong to several organizations. A verification email is sent immediately."
      footer={
        <span className="flex flex-wrap items-center gap-1">
          Already have an account?
          <Link href="/auth/sign-in" className="text-accent-ink underline-offset-4 hover:underline">
            Sign in
          </Link>
        </span>
      }
    >
      {formError === null ? null : <ErrorState error={formError} compact />}

      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void onSubmit();
        }}
      >
        <Input
          label="Display name"
          autoComplete="name"
          required
          {...form.register("displayName")}
          {...(form.formState.errors.displayName === undefined
            ? {}
            : { error: form.formState.errors.displayName.message })}
        />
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
          autoComplete="new-password"
          required
          hint={hints.length === 0 ? "At least 8 characters." : `Suggestions: ${hints.join(", ")}.`}
          {...form.register("password")}
          {...(form.formState.errors.password === undefined
            ? {}
            : { error: form.formState.errors.password.message })}
        />
        <Input
          label="Confirm password"
          type="password"
          autoComplete="new-password"
          required
          {...form.register("confirmPassword")}
          {...(form.formState.errors.confirmPassword === undefined
            ? {}
            : { error: form.formState.errors.confirmPassword.message })}
        />
        <Button type="submit" loading={form.formState.isSubmitting} fullWidth>
          Create account
        </Button>
      </form>
    </AuthCard>
  );
}
