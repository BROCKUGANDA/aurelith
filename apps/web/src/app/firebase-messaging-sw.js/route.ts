import { firebaseConfig } from "@/lib/firebase/config";

export const dynamic = "force-static";

export function GET(): Response {
  const config = JSON.stringify(firebaseConfig);
  const worker = `importScripts(
  "https://www.gstatic.com/firebasejs/13.4.0/firebase-app-compat.js",
  "https://www.gstatic.com/firebasejs/13.4.0/firebase-messaging-compat.js"
);
const firebaseConfig = ${config};
if (!firebaseConfig) {
  console.error("AURELITH Firebase messaging is not configured.");
} else {
  firebase.initializeApp(firebaseConfig);
  const messaging = firebase.messaging();
  messaging.onBackgroundMessage((payload) => {
    const title = payload.notification?.title || payload.data?.title || "AURELITH notification";
    const body = payload.notification?.body || payload.data?.body || "You have a new notification.";
    const tag = payload.data?.tag;
    self.registration.showNotification(title, {
      body,
      ...(typeof tag === "string" ? { tag } : {}),
      data: { url: payload.data?.url || "/app/notifications" },
    });
  });
}
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = event.notification.data?.url || "/app/notifications";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      const existing = clients.find((client) => "navigate" in client);
      if (existing) return existing.navigate(target);
      return self.clients.openWindow(target);
    }),
  );
});
`;
  return new Response(worker, {
    headers: {
      "Content-Type": "application/javascript; charset=utf-8",
      "Service-Worker-Allowed": "/",
      "Cache-Control": "no-store",
    },
  });
}
