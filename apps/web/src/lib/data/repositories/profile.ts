"use client";

import { doc, getDoc, updateDoc } from "firebase/firestore";
import { AurelithError } from "@/lib/domain/errors";
import { getFirestoreDb } from "@/lib/firebase/firestore";
import { callFunction } from "@/lib/firebase/functions";
import { mapFirestoreError } from "@/lib/data/firestore-map";
import {
  planProfilePersistence,
  profileFieldsSchema,
  type ProfileDraft,
  type ProfileFields,
  type ProfilePersistencePlan,
} from "@/lib/settings/profile";

/**
 * `users/{uid}` reads/writes for the profile page.
 *
 * displayName goes through a direct owner update (allowed by firestore.rules);
 * locale/timeZone/defaultModelProfileId go through `setUserPreferences`, whose
 * strict schema would reject displayName.
 */
export async function readProfileFields(uid: string): Promise<ProfileFields | null> {
  try {
    const snapshot = await getDoc(doc(getFirestoreDb(), "users", uid));
    if (!snapshot.exists()) return null;
    const parsed = profileFieldsSchema.safeParse(snapshot.data());
    if (!parsed.success) {
      throw new AurelithError("DOCUMENT_INVALID", { context: { reason: "profile_shape", operation: "profile.read" } });
    }
    return parsed.data;
  } catch (error) {
    throw mapFirestoreError(error, "profile.read");
  }
}

export async function updateDisplayName(uid: string, displayName: string): Promise<void> {
  try {
    await updateDoc(doc(getFirestoreDb(), "users", uid), { displayName, updatedAt: new Date() });
  } catch (error) {
    throw mapFirestoreError(error, "profile.displayName");
  }
}

export async function writePreferences(preferences: ProfilePersistencePlan["preferences"]): Promise<void> {
  if (Object.keys(preferences).length === 0) return;
  await callFunction<{ preferences: ProfilePersistencePlan["preferences"] }, unknown>("setUserPreferences", {
    preferences,
  });
}

/** Applies a plan: Firestore field first, then the callable payload (both or neither reported). */
export async function saveProfile(uid: string, current: ProfileDraft, next: ProfileDraft): Promise<ProfilePersistencePlan> {
  const plan = planProfilePersistence(current, next);
  if (plan.errors.length > 0) return plan;
  if (plan.displayName !== null) await updateDisplayName(uid, plan.displayName);
  await writePreferences(plan.preferences);
  return plan;
}
