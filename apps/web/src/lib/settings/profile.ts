import { z } from "zod";

/**
 * Profile settings persistence mapping.
 *
 * The three sinks are different on purpose, and the page must say which is which:
 *   - `setUserPreferences` allowlist (functions/src/modules/identity.ts):
 *     locale, timeZone, theme, reducedMotion, defaultModelProfileId, notifications.
 *     **displayName is not in that allowlist.**
 *   - Firestore `users/{uid}` update allowlist (firestore.rules): displayName,
 *     photoURL, locale, timeZone, theme, reducedMotion, defaultModelProfileId, …
 *     The owner may write `displayName` directly; the server never accepts it via
 *     the preferences callable.
 *   - Local-only: nothing here — theme/accent/motion and the execution policy are
 *     handled by their own stores, not by this page.
 */
export const PROFILE_LOCALE_PATTERN = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/;

export interface ProfileDraft {
  readonly displayName: string;
  readonly locale: string;
  readonly timeZone: string;
  readonly defaultModelProfileId: string;
}

export interface PreferencesPayload {
  readonly locale?: string;
  readonly timeZone?: string;
  readonly defaultModelProfileId?: string;
}

export interface ProfilePersistencePlan {
  /** Fields written through `setUserPreferences` (server allowlist). */
  readonly preferences: PreferencesPayload;
  /** `displayName` written straight to `users/{uid}` — the callable refuses it. */
  readonly displayName: string | null;
  /** Human-readable field-level errors; an empty list means the plan is valid. */
  readonly errors: readonly string[];
  /** Which sink each field uses, for the in-product disclosure. */
  readonly sinks: readonly { readonly field: string; readonly sink: string }[];
}

const SINKS: readonly { readonly field: string; readonly sink: string }[] = [
  { field: "display name", sink: "users/{uid}.displayName — direct Firestore update (not in the callable allowlist)" },
  { field: "locale", sink: "setUserPreferences → users/{uid}.locale" },
  { field: "time zone", sink: "setUserPreferences → users/{uid}.timeZone" },
  { field: "default model", sink: "setUserPreferences → users/{uid}.defaultModelProfileId" },
];

export function describeProfileSinks(): readonly { readonly field: string; readonly sink: string }[] {
  return SINKS;
}

/** Pure: decides what to send where, and refuses a malformed draft before I/O. */
export function planProfilePersistence(current: ProfileDraft, next: ProfileDraft): ProfilePersistencePlan {
  const errors: string[] = [];
  const displayName = next.displayName.trim();
  const locale = next.locale.trim();
  const timeZone = next.timeZone.trim();
  const modelId = next.defaultModelProfileId.trim();

  if (displayName.length === 0 || displayName.length > 120) {
    errors.push("Display name must be 1–120 characters.");
  }
  if (!PROFILE_LOCALE_PATTERN.test(locale)) {
    errors.push("Locale must be a BCP-47 tag such as en or en-GB.");
  }
  if (timeZone.length === 0 || timeZone.length > 64) {
    errors.push("Time zone must be a non-empty IANA name.");
  }
  if (modelId.length > 128) {
    errors.push("Default model id must be 128 characters or fewer.");
  }

  const preferences: PreferencesPayload = {
    ...(locale === current.locale.trim() ? {} : { locale }),
    ...(timeZone === current.timeZone.trim() ? {} : { timeZone }),
    ...(modelId === current.defaultModelProfileId.trim() ? {} : { defaultModelProfileId: modelId }),
  };

  return {
    preferences,
    displayName: displayName === current.displayName.trim() ? null : displayName,
    errors,
    sinks: SINKS,
  };
}

/** `users/{uid}` fields this page reads; absent values stay null, never defaulted silently. */
export const profileFieldsSchema = z
  .object({
    displayName: z.string().nullable().optional(),
    locale: z.string().nullable().optional(),
    timeZone: z.string().nullable().optional(),
    defaultModelProfileId: z.string().nullable().optional(),
  })
  .passthrough();

export type ProfileFields = z.infer<typeof profileFieldsSchema>;

export function toDraft(fields: ProfileFields | null): ProfileDraft {
  return {
    displayName: fields?.displayName ?? "",
    locale: fields?.locale ?? "",
    timeZone: fields?.timeZone ?? "",
    defaultModelProfileId: fields?.defaultModelProfileId ?? "",
  };
}
