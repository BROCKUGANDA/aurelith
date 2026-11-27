import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MfaEnrollment } from "../mfa-enrollment";

const mocks = vi.hoisted(() => ({ generate: vi.fn(), enroll: vi.fn(), unenroll: vi.fn(), enrolled: vi.fn() }));
vi.mock("firebase/auth", () => ({
  multiFactor: () => ({ enrolledFactors: mocks.enrolled(), getSession: vi.fn().mockResolvedValue({}), enroll: mocks.enroll, unenroll: mocks.unenroll }),
  TotpMultiFactorGenerator: { generateSecret: mocks.generate, assertionForEnrollment: (_secret: unknown, code: string) => ({ code }) },
}));
vi.mock("@/lib/firebase/client", () => ({ getFirebaseAuth: () => ({ currentUser: { uid: "u1", reload: vi.fn(), getIdToken: vi.fn().mockResolvedValue("token") } }) }));

describe("MFA enrollment", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.enrolled.mockReturnValue([]);
    mocks.generate.mockResolvedValue({ secretKey: "secret", qrCode: "otpauth://totp/test", codeIntervalSeconds: 30, codeLength: 6 });
  });
  it("enrolls a TOTP factor only after verification", async () => {
    render(<MfaEnrollment />);
    fireEvent.click(screen.getByRole("button", { name: "Set up authenticator" }));
    expect(await screen.findByLabelText("Manual setup key")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Verification code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify and enroll" }));
    await waitFor(() => expect(mocks.enroll).toHaveBeenCalledWith(expect.objectContaining({ code: "123456" }), "Authenticator app"));
  });
});
