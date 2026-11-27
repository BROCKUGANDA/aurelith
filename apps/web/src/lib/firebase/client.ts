import { getApp, getApps, initializeApp, type FirebaseApp } from "firebase/app";
import { getAuth, type Auth } from "firebase/auth";
import { getAI, GoogleAIBackend, type AI } from "firebase/ai";
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from "firebase/app-check";
import { AurelithError } from "@/lib/domain/errors";
import { firebaseConfig, MISSING_FIREBASE_ENV_KEYS, recaptchaSiteKey } from "./config";

/**
 * Lazy singletons. Nothing here runs at import time, because the Firebase SDK
 * must never execute during server rendering and a missing config must degrade
 * into a reported state instead of a crash at module load.
 */

let appInstance: FirebaseApp | null = null;
let authInstance: Auth | null = null;
let aiInstance: AI | null = null;

function requireConfig() {
  if (firebaseConfig === null) {
    throw new AurelithError("INTERNAL_ERROR", {
      context: {
        reason: "firebase_not_configured",
        missing: MISSING_FIREBASE_ENV_KEYS.join(","),
      },
    });
  }
  return firebaseConfig;
}

function ensureAppCheck(app: FirebaseApp): void {
  if (recaptchaSiteKey.trim().length === 0) return;
  if (typeof window === "undefined") return;

  try {
    initializeAppCheck(app, {
      provider: new ReCaptchaEnterpriseProvider(recaptchaSiteKey),
      isTokenAutoRefreshEnabled: true,
    });
  } catch (error) {
    // App Check registration is best-effort at boot: a failure must not block
    // local-first usage, and it must not be silent.
    console.warn("[aurelith] App Check initialisation failed", error);
  }
}

export function getFirebaseApp(): FirebaseApp {
  if (appInstance !== null) return appInstance;

  const config = requireConfig();
  const options = {
    apiKey: config.apiKey,
    authDomain: config.authDomain,
    projectId: config.projectId,
    storageBucket: config.storageBucket,
    messagingSenderId: config.messagingSenderId,
    appId: config.appId,
    ...(config.measurementId === null ? {} : { measurementId: config.measurementId }),
  };

  appInstance = getApps().length > 0 ? getApp() : initializeApp(options);
  ensureAppCheck(appInstance);

  return appInstance;
}

export function getFirebaseAuth(): Auth {
  if (authInstance !== null) return authInstance;
  authInstance = getAuth(getFirebaseApp());
  return authInstance;
}

export function getFirebaseAI(): AI {
  if (aiInstance !== null) return aiInstance;
  aiInstance = getAI(getFirebaseApp(), { backend: new GoogleAIBackend() });
  return aiInstance;
}

/** Test/DI seam: lets tests or a preview runtime drop cached instances. */
export function resetFirebaseClients(): void {
  appInstance = null;
  authInstance = null;
  aiInstance = null;
}
