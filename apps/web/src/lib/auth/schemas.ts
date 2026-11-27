import { z } from "zod";

/**
 * Client-side credential schemas. The server (Firebase Auth) is authoritative;
 * these exist to fail fast with field-level messages instead of a round trip.
 */
export const emailField = z
  .string()
  .trim()
  .min(3, "Enter your email address")
  .max(254, "That email address is too long")
  .pipe(z.email("Enter a valid email address"));

export const passwordField = z
  .string()
  .min(8, "Use at least 8 characters")
  .max(128, "Use 128 characters or fewer");

export const displayNameField = z
  .string()
  .trim()
  .min(2, "Use at least 2 characters")
  .max(120, "Use 120 characters or fewer");

export const signInSchema = z.object({
  email: emailField,
  password: z.string().min(1, "Enter your password").max(128),
});

export const signUpSchema = z
  .object({
    displayName: displayNameField,
    email: emailField,
    password: passwordField,
    confirmPassword: z.string().min(1, "Repeat your password"),
  })
  .refine((value) => value.password === value.confirmPassword, {
    path: ["confirmPassword"],
    message: "Passwords do not match",
  });

export const recoverSchema = z.object({ email: emailField });

export type SignInValues = z.infer<typeof signInSchema>;
export type SignUpValues = z.infer<typeof signUpSchema>;
export type RecoverValues = z.infer<typeof recoverSchema>;

/** Minimum viable strength signal; shown as guidance, never as a fake score. */
export function passwordGuidance(password: string): string[] {
  const hints: string[] = [];
  if (password.length < 12) hints.push("12+ characters is stronger");
  if (!/[A-Z]/.test(password)) hints.push("add an uppercase letter");
  if (!/[0-9]/.test(password)) hints.push("add a number");
  if (!/[^A-Za-z0-9]/.test(password)) hints.push("add a symbol");
  return hints;
}
