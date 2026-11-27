import type { Metadata } from "next";
import { PublicFooter } from "@/components/marketing/public-footer";
import { PublicHeader } from "@/components/marketing/public-header";

export const metadata: Metadata = {
  title: { default: "AURELITH", template: "%s · AURELITH" },
  description:
    "AURELITH is a hybrid intelligence operating environment: local and cloud inference behind one interface, with agents, workflows, knowledge collections and an audit trail.",
};

/**
 * Shared chrome for every public page. Each page owns its `<main id="main">`
 * so the skip link target exists exactly once and heading order starts at h1.
 */
export default function PublicLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <PublicHeader />
      {children}
      <PublicFooter />
    </>
  );
}
