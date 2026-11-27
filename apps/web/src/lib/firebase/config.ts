/**
 * Firebase web configuration.
 *
 * Next.js inlines `process.env.NEXT_PUBLIC_*` at build time, so every read must
 * be a static property access. An absent/empty config is a supported state:
 * AURELITH runs local-first and reports cloud capability as unavailable.
 */

export interface FirebaseWebConfig {
  readonly apiKey: string;
  readonly authDomain: string;
  readonly projectId: string;
  readonly storageBucket: string;
  readonly messagingSenderId: string;
  readonly appId: string;
  readonly measurementId: string | null;
}

const REQUIRED_KEYS = [
  "NEXT_PUBLIC_FIREBASE_API_KEY",
  "NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN",
  "NEXT_PUBLIC_FIREBASE_PROJECT_ID",
  "NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET",
  "NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID",
  "NEXT_PUBLIC_FIREBASE_APP_ID",
] as const;

type RequiredKey = (typeof REQUIRED_KEYS)[number];

function readEnv(): Record<RequiredKey | "NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID", string> {
  return {
    NEXT_PUBLIC_FIREBASE_API_KEY: process.env.NEXT_PUBLIC_FIREBASE_API_KEY ?? "",
    NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN ?? "",
    NEXT_PUBLIC_FIREBASE_PROJECT_ID: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ?? "",
    NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET ?? "",
    NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID:
      process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID ?? "",
    NEXT_PUBLIC_FIREBASE_APP_ID: process.env.NEXT_PUBLIC_FIREBASE_APP_ID ?? "",
    NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID: process.env.NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID ?? "",
  };
}

const env = readEnv();

export const MISSING_FIREBASE_ENV_KEYS: readonly string[] = REQUIRED_KEYS.filter(
  (key) => env[key].trim().length === 0,
);

export const firebaseConfig: FirebaseWebConfig | null =
  MISSING_FIREBASE_ENV_KEYS.length === 0
    ? {
        apiKey: env.NEXT_PUBLIC_FIREBASE_API_KEY,
        authDomain: env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
        projectId: env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
        storageBucket: env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
        messagingSenderId: env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
        appId: env.NEXT_PUBLIC_FIREBASE_APP_ID,
        measurementId:
          env.NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID.trim().length > 0
            ? env.NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID
            : null,
      }
    : null;

export const isFirebaseConfigured = firebaseConfig !== null;

export const recaptchaSiteKey = process.env.NEXT_PUBLIC_RECAPTCHA_ENTERPRISE_SITE_KEY ?? "";

export const defaultCloudModel = process.env.NEXT_PUBLIC_FIREBASE_AI_MODEL ?? "gemini-3.8-flash";

/** Callable region; must match the deployed functions region. */
export const functionsRegion = process.env.NEXT_PUBLIC_FIREBASE_FUNCTIONS_REGION ?? "us-central1";

/** Execution preference persisted by the user (see stores/execution-store). */
export const DEFAULT_EXECUTION_MODE = "hybrid" as const;
