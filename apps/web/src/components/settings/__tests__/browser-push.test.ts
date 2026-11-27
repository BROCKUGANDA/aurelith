import { describe, expect, it, vi, beforeEach } from "vitest";
import { enableBrowserPush } from "../browser-push";

const mocks = vi.hoisted(() => ({ register: vi.fn(), token: vi.fn(), message: vi.fn() }));
vi.mock("firebase/messaging", () => ({
  getMessaging: () => ({}),
  getToken: mocks.token,
  onMessage: mocks.message,
  isSupported: vi.fn().mockResolvedValue(true),
}));
vi.mock("@/lib/firebase/client", () => ({ getFirebaseApp: () => ({}) }));

describe("browser push consent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("NEXT_PUBLIC_FCM_VAPID_KEY", "test-vapid-key");
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { serviceWorker: { register: mocks.register, ready: Promise.resolve({}) } } });
    Object.defineProperty(globalThis, "Notification", { configurable: true, value: { permission: "default", requestPermission: vi.fn().mockResolvedValue("granted") } });
    mocks.register.mockResolvedValue({});
    mocks.token.mockResolvedValue("browser-token-at-least-20-chars");
  });
  it("does not register or acquire a token before explicit consent", async () => {
    await expect(enableBrowserPush(false)).rejects.toThrow(/consent/i);
    expect(mocks.register).not.toHaveBeenCalled();
    expect(mocks.token).not.toHaveBeenCalled();
  });
  it("registers the service worker, acquires FCM token and attaches foreground handler after consent", async () => {
    await expect(enableBrowserPush(true)).resolves.toBe("browser-token-at-least-20-chars");
    expect(mocks.register).toHaveBeenCalledWith("/firebase-messaging-sw.js", { scope: "/" });
    expect(mocks.message).toHaveBeenCalledOnce();
  });
});
