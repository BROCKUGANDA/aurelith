"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { isFirebaseConfigured } from "@/lib/firebase/config";
import { useAuthStore } from "@/stores/auth-store";
import { isCompletedLocally, isDismissed } from "@/lib/onboarding/state";
/** Redirects only when a real backend is configured, the user is signed in, and
 * neither a local completion marker nor an explicit dismissal exists. The server
 * profile has no preferences-completion field, so the local marker is the only
 * durable signal for now; that limitation is stated in the wizard summary. */
export function OnboardingGate({ children }: { readonly children: React.ReactNode }) {
  const router = useRouter();
  const status = useAuthStore((state) => state.status);
  useEffect(() => {
    if (!isFirebaseConfigured) return;
    if (status !== "signed-in") return;
    if (isDismissed() || isCompletedLocally()) return;
    router.replace("/onboarding");
  }, [router, status]);
  return <>{children}</>;
}
