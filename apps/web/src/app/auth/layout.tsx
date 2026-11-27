import type { Metadata } from "next";
import { AuthShell } from "@/components/auth/auth-card";

export const metadata: Metadata = {
  title: { default: "Account", template: "%s · AURELITH" },
  description: "Sign in, create an account, recover access or verify your email for AURELITH.",
  robots: { index: false, follow: false },
};

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return <AuthShell>{children}</AuthShell>;
}
