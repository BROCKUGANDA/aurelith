import { getFirestore, type Firestore } from "firebase/firestore";
import { AurelithError } from "@/lib/domain/errors";
import { getFirebaseApp } from "./client";
import { isFirebaseConfigured } from "./config";

let firestore: Firestore | null = null;

export function getFirestoreDb(): Firestore {
  if (!isFirebaseConfigured) {
    throw new AurelithError("INTERNAL_ERROR", {
      context: { reason: "firebase_not_configured", surface: "firestore" },
    });
  }
  firestore ??= getFirestore(getFirebaseApp());
  return firestore;
}

/** Test/preview seam. */
export function resetFirestore(): void {
  firestore = null;
}
