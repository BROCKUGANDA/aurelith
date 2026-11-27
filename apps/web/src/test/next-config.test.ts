import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";

describe("browser security policy", () => {
  it("allows same-origin microphone capture while denying camera and geolocation", async () => {
    const groups = await nextConfig.headers?.();
    const headers = groups?.[0]?.headers ?? [];
    const permissions = headers.find((header) => header.key === "Permissions-Policy")?.value;
    expect(permissions).toContain("microphone=(self)");
    expect(permissions).toContain("camera=()");
    expect(permissions).toContain("geolocation=()");
  });

  it("ships an enforced content security policy with no framing or object embedding", async () => {
    const groups = await nextConfig.headers?.();
    const headers = groups?.[0]?.headers ?? [];
    const csp = headers.find((header) => header.key === "Content-Security-Policy")?.value;
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("connect-src");
  });
});
