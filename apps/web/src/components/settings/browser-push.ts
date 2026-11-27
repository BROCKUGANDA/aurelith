"use client";

import { getFirebaseApp } from "@/lib/firebase/client";

let foregroundCleanup: (() => void) | null = null;

/** Acquire a browser FCM token only after the caller records explicit push consent. */
export async function enableBrowserPush(consented: boolean): Promise<string> {
  if (!consented) throw new Error("Push notification consent is required before token acquisition.");
  if (typeof window === "undefined" || !("serviceWorker" in navigator) || !("Notification" in window)) {
    throw new Error("This browser does not support web push notifications.");
  }
  const vapidKey = process.env["NEXT_PUBLIC_FCM_VAPID_KEY"];
  if (vapidKey === undefined || vapidKey.trim() === "") throw new Error("NEXT_PUBLIC_FCM_VAPID_KEY is not configured.");
  const { getMessaging, getToken, isSupported, onMessage } = await import("firebase/messaging");
  if (!(await isSupported())) throw new Error("Firebase Messaging is not supported by this browser.");
  const permission = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
  if (permission !== "granted") throw new Error("Notification permission was not granted.");
  await navigator.serviceWorker.register("/firebase-messaging-sw.js", { scope: "/" });
  const messaging = getMessaging(getFirebaseApp());
  const token = await getToken(messaging, { vapidKey, serviceWorkerRegistration: await navigator.serviceWorker.ready });
  foregroundCleanup?.();
  foregroundCleanup = onMessage(messaging, (payload) => {
    const title = payload.notification?.title ?? payload.data?.["title"] ?? "AURELITH notification";
    const body = payload.notification?.body ?? payload.data?.["body"] ?? "You have a new notification.";
    const tag = payload.data?.["tag"];
    new Notification(title, { body, ...(typeof tag === "string" ? { tag } : {}) });
  });
  return token;
}

export function stopForegroundPush(): void {
  foregroundCleanup?.();
  foregroundCleanup = null;
}
