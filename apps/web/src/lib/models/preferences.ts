"use client";

import { doc, getDoc } from "firebase/firestore";
import { AurelithError } from "@/lib/domain/errors";
import { getFirestoreDb } from "@/lib/firebase/firestore";
import { callFunction } from "@/lib/firebase/functions";
import { mapFirestoreError } from "@/lib/data/firestore-map";

/**
 * `users/{uid}.defaultModelProfileId`.
 *
 * firestore.rules lets the owner `get` their own document, and
 * `setUserPreferences` accepts `defaultModelProfileId` in its allowlist, so the
 * preference is readable and writable without a new field or callable.
 */
export const DEFAULT_MODEL_FIELD = "defaultModelProfileId";

export async function readDefaultModelProfileId(uid: string): Promise<string | null> {
  try {
    const snapshot = await getDoc(doc(getFirestoreDb(), "users", uid));
    if (!snapshot.exists()) return null;
    const value = snapshot.data()[DEFAULT_MODEL_FIELD];
    return typeof value === "string" && value.trim().length > 0 ? value : null;
  } catch (error) {
    throw mapFirestoreError(error, "users.defaultModel");
  }
}

export async function setDefaultModelProfileId(modelId: string): Promise<void> {
  const trimmed = modelId.trim();
  if (trimmed.length === 0 || trimmed.length > 128) {
    throw new AurelithError("DOCUMENT_INVALID", {
      context: { reason: "invalid_model_id", operation: "setUserPreferences" },
    });
  }
  await callFunction<{ preferences: { defaultModelProfileId: string } }, unknown>("setUserPreferences", {
    preferences: { defaultModelProfileId: trimmed },
  });
}
