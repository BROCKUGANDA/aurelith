import { describe, expect, it } from "vitest";
import { GET } from "../app/firebase-messaging-sw.js/route";

describe("Firebase messaging service worker", () => {
  it("serves executable worker code with background and click handlers", async () => {
    const response = await GET();
    expect(response.headers.get("content-type")).toContain("application/javascript");
    expect(response.headers.get("service-worker-allowed")).toBe("/");
    const source = await response.text();
    expect(source).toContain("firebase-messaging-compat.js");
    expect(source).toContain("onBackgroundMessage");
    expect(source).toContain("notificationclick");
    expect(source).toContain("showNotification");
  });
});
