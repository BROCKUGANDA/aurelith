import {
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  getIdTokenResult,
  onAuthStateChanged,
  reload,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithCustomToken as firebaseSignInWithCustomToken,
  signInWithPopup,
  signOut,
  updateProfile,
  type Unsubscribe,
  type User,
} from "firebase/auth";
import { doc, getDoc } from "firebase/firestore";
import { z } from "zod";
import { AurelithError, toAurelithError } from "@/lib/domain/errors";
import { getFirebaseAuth } from "./client";
import { isFirebaseConfigured } from "./config";
import { getFirestoreDb } from "./firestore";
import { callFunction } from "./functions";

export interface AuthClaims {
  readonly emailVerified: boolean;
  readonly platformAdmin: boolean;
  readonly mfa: boolean;
  readonly signInProvider: string | null;
}

export interface UserProfile {
  readonly uid: string;
  readonly email: string | null;
  readonly displayName: string | null;
  readonly plan: string;
  readonly status: string;
  readonly defaultOrgId: string | null;
  readonly orgIds: readonly string[];
  readonly mfaEnrolled: boolean;
}

export interface OrganizationMembership {
  readonly orgId: string;
  readonly name: string;
  readonly slug: string;
  readonly plan: string;
  readonly roleIds: readonly string[];
  readonly status: string;
}

export interface AuthSession {
  readonly user: User;
  readonly claims: AuthClaims;
  readonly profile: UserProfile | null;
  readonly organizations: readonly OrganizationMembership[];
  /** Non-null when the session is valid but profile/org reads degraded. */
  readonly profileError: AurelithError | null;
}

const USERS = "users";
const ORGANIZATIONS = "organizations";
const MEMBERSHIPS = "memberships";

function requireConfigured(): void {
  if (!isFirebaseConfigured) {
    throw new AurelithError("AUTH_REQUIRED", {
      context: { reason: "firebase_not_configured" },
    });
  }
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

const unknownRecordSchema = z.record(z.string(), z.unknown());

/** Firestore/claims maps arrive as unknown; parse once, then read typed values. */
function readRecord(value: unknown): Record<string, unknown> | null {
  const parsed = unknownRecordSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export async function readClaims(user: User): Promise<AuthClaims> {
  const token = await getIdTokenResult(user);
  const claims = token.claims;
  const firebaseClaim = readRecord(claims["firebase"]);
  const signInProvider =
    firebaseClaim === null ? null : readString(firebaseClaim["sign_in_provider"]);

  return {
    emailVerified: user.emailVerified,
    platformAdmin: claims["platformAdmin"] === true,
    mfa: signInProvider === "phone" || firebaseClaim?.["sign_in_second_factor"] !== undefined,
    signInProvider,
  };
}

export async function fetchUserProfile(uid: string): Promise<UserProfile | null> {
  const snapshot = await getDoc(doc(getFirestoreDb(), USERS, uid));
  if (!snapshot.exists()) return null;

  const data = snapshot.data();
  const mfa = readRecord(data["mfa"]);

  return {
    uid,
    email: readString(data["email"]),
    displayName: readString(data["displayName"]),
    plan: readString(data["plan"]) ?? "free",
    status: readString(data["status"]) ?? "unknown",
    defaultOrgId: readString(data["defaultOrgId"]),
    orgIds: readStringArray(data["orgIds"]),
    mfaEnrolled: mfa?.["enrolled"] === true,
  };
}

/**
 * Reads the organizations the user belongs to. The contract keeps the id list on
 * `users/{uid}.orgIds` and the membership under the org subcollection, so one
 * profile read plus N membership reads is the whole path (docs/DATABASE.md §3.1,
 * §3.2). Rule denials surface as AUTH_DENIED rather than an empty list.
 */
export async function fetchOrganizations(
  profile: UserProfile,
  uid: string,
): Promise<OrganizationMembership[]> {
  if (profile.orgIds.length === 0) return [];

  const db = getFirestoreDb();
  const reads: Promise<OrganizationMembership | null>[] = profile.orgIds.map(async (orgId) => {
    const [orgSnap, memberSnap] = await Promise.all([
      getDoc(doc(db, ORGANIZATIONS, orgId)),
      getDoc(doc(db, ORGANIZATIONS, orgId, MEMBERSHIPS, uid)),
    ]);

    if (!orgSnap.exists()) return null;
    const org = orgSnap.data();
    const membership = memberSnap.exists() ? memberSnap.data() : null;

    return {
      orgId,
      name: readString(org["name"]) ?? orgId,
      slug: readString(org["slug"]) ?? orgId,
      plan: readString(org["plan"]) ?? "free",
      roleIds: membership === null ? [] : readStringArray(membership["roleIds"]),
      status: membership === null ? "unknown" : (readString(membership["status"]) ?? "unknown"),
    } satisfies OrganizationMembership;
  });

  const settled = await Promise.all(reads);
  return settled.filter((org): org is OrganizationMembership => org !== null);
}

export interface BootstrapProfileInput {
  readonly displayName?: string;
  readonly locale?: string;
  readonly timeZone?: string;
}

/** Backend callable: idempotent profile creation (functions/src/modules/identity.ts). */
export async function bootstrapUserProfile(
  input: BootstrapProfileInput = {},
): Promise<{ created: boolean }> {
  return callFunction<BootstrapProfileInput, { created: boolean }>(
    "bootstrapUserProfile",
    input,
  );
}

export async function loadSession(user: User): Promise<AuthSession> {
  const claims = await readClaims(user);

  let profile: UserProfile | null = null;
  let organizations: OrganizationMembership[] = [];
  let profileError: AurelithError | null = null;

  try {
    profile = await fetchUserProfile(user.uid);
    if (profile === null) {
      // First sign-in on a fresh project: create the profile, then re-read.
      await bootstrapUserProfile({
        ...(user.displayName === null ? {} : { displayName: user.displayName }),
      });
      profile = await fetchUserProfile(user.uid);
    }
    if (profile !== null) {
      organizations = await fetchOrganizations(profile, user.uid);
    }
  } catch (error) {
    profileError = toAurelithError(error, { context: { operation: "auth.loadSession" } });
  }

  return { user, claims, profile, organizations, profileError };
}

/* -------------------------------------------------------------------------- */
/* Credential flows — every failure is a taxonomy error.                      */
/* -------------------------------------------------------------------------- */

export async function signInWithEmail(email: string, password: string): Promise<User> {
  requireConfigured();
  try {
    const credential = await signInWithEmailAndPassword(getFirebaseAuth(), email, password);
    return credential.user;
  } catch (error) {
    throw toAurelithError(error, { context: { operation: "auth.signInWithEmail" } });
  }
}

export async function signUpWithEmail(
  email: string,
  password: string,
  displayName: string,
): Promise<User> {
  requireConfigured();
  try {
    const credential = await createUserWithEmailAndPassword(getFirebaseAuth(), email, password);
    const user = credential.user;
    if (displayName.trim().length > 0) {
      await updateProfile(user, { displayName: displayName.trim() });
    }
    await sendEmailVerification(user);
    await bootstrapUserProfile({
      displayName: displayName.trim(),
    }).catch((error: unknown) => {
      // Profile creation can be retried from the verify page; the account exists.
      console.warn("[aurelith] profile bootstrap failed after sign-up", error);
    });
    return user;
  } catch (error) {
    throw toAurelithError(error, { context: { operation: "auth.signUpWithEmail" } });
  }
}

export async function signInWithGoogle(): Promise<User> {
  requireConfigured();
  try {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    const credential = await signInWithPopup(getFirebaseAuth(), provider);
    return credential.user;
  } catch (error) {
    throw toAurelithError(error, { context: { operation: "auth.signInWithGoogle" } });
  }
}

export async function signInWithCustomToken(token: string): Promise<User> {
  requireConfigured();
  try {
    const credential = await firebaseSignInWithCustomToken(getFirebaseAuth(), token);
    return credential.user;
  } catch (error) {
    throw toAurelithError(error, { context: { operation: "auth.signInWithCustomToken" } });
  }
}

export async function signOutUser(): Promise<void> {
  requireConfigured();
  try {
    await signOut(getFirebaseAuth());
  } catch (error) {
    throw toAurelithError(error, { context: { operation: "auth.signOut" } });
  }
}

export async function sendPasswordReset(email: string): Promise<void> {
  requireConfigured();
  try {
    await sendPasswordResetEmail(getFirebaseAuth(), email);
  } catch (error) {
    throw toAurelithError(error, { context: { operation: "auth.sendPasswordReset" } });
  }
}

export async function sendVerificationEmail(): Promise<void> {
  requireConfigured();
  const user = getFirebaseAuth().currentUser;
  if (user === null) {
    throw new AurelithError("AUTH_REQUIRED", { context: { operation: "auth.sendVerification" } });
  }
  try {
    await sendEmailVerification(user);
  } catch (error) {
    throw toAurelithError(error, { context: { operation: "auth.sendVerification" } });
  }
}

/** Re-reads the ID token so a verified email is reflected without a reload. */
export async function reloadCurrentUser(): Promise<User | null> {
  const user = getFirebaseAuth().currentUser;
  if (user === null) return null;
  try {
    await reload(user);
    await getIdTokenResult(user, true);
    return getFirebaseAuth().currentUser;
  } catch (error) {
    throw toAurelithError(error, { context: { operation: "auth.reload" } });
  }
}

export function subscribeToAuth(
  next: (user: User | null) => void,
  onError?: (error: AurelithError) => void,
): Unsubscribe {
  return onAuthStateChanged(
    getFirebaseAuth(),
    next,
    (error) => {
      onError?.(toAurelithError(error, { context: { operation: "auth.onAuthStateChanged" } }));
    },
  );
}
