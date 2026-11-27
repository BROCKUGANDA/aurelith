import type { Metadata } from "next";
import { AuthGate } from "@/components/auth/auth-gate";
import { AppShell } from "@/components/shell/app-shell";
import { OnboardingGate } from "@/components/onboarding/gate";

export const metadata: Metadata = {
  title: { default: "Workspace", template: "%s · AURELITH" },
  description:
    "AURELITH workspace: hybrid conversations, knowledge collections, agents and workflows.",
};

export default function WorkspaceLayout({ children }: { children: React.ReactNode }) {
  return (
    <AuthGate>
      <OnboardingGate>
        <AppShell>{children}</AppShell>
      </OnboardingGate>
    </AuthGate>
  );
}
