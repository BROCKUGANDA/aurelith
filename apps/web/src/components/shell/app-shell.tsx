"use client";

import { useState, type ReactNode } from "react";
import { Info } from "lucide-react";
import { Drawer } from "@/components/ui/dialog";
import { useInferenceAvailability } from "@/lib/hooks/use-inference-availability";
import { isFirebaseConfigured } from "@/lib/firebase/config";
import { useShellStore } from "@/stores/shell-store";
import { CommandPalette } from "./command-palette";
import { Sidebar } from "./sidebar";
import { Topbar } from "./topbar";

function LocalFirstNotice() {
  if (isFirebaseConfigured) return null;

  return (
    <div className="flex items-start gap-2 border-b border-line-subtle bg-surface-secondary/60 px-4 py-2 text-caption text-ink-muted">
      <Info aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-[var(--color-state-information)]" />
      <p>
        <span className="font-medium text-ink-secondary">Local-first mode.</span> Firebase is not
        configured, so sign-in, cloud inference and sync are unavailable. Everything on this page is
        stored in this browser.{" "}
        <a href="/docs#configuration" className="text-accent-ink underline-offset-4 hover:underline">
          Configuration guide
        </a>
      </p>
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const collapsed = useShellStore((state) => state.sidebarCollapsed);
  const toggleSidebar = useShellStore((state) => state.toggleSidebar);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const availability = useInferenceAvailability();

  return (
    <div className="flex min-h-dvh" data-command-palette-open={searchOpen}>
      <Sidebar collapsed={collapsed} onToggle={toggleSidebar} />

      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar
          onOpenMobileNav={() => setMobileNavOpen(true)}
          onOpenSearch={() => setSearchOpen(true)}
          availability={availability}
        />
        <LocalFirstNotice />
        <main id="main" tabIndex={-1} className="flex-1 px-4 py-6 outline-none sm:px-6 lg:px-8">
          <div className="mx-auto w-full max-w-[var(--layout-content)]">{children}</div>
        </main>
      </div>

      <Drawer
        open={mobileNavOpen}
        onOpenChange={setMobileNavOpen}
        title="Navigation"
        side="left"
        widthClassName="max-w-[19rem]"
      >
        <div className="-mx-5 -my-4 h-full">
          <Sidebar
            collapsed={false}
            onToggle={() => undefined}
            onNavigate={() => setMobileNavOpen(false)}
            variant="drawer"
            className="h-full w-full border-r-0"
          />
        </div>
      </Drawer>

      <CommandPalette open={searchOpen} onOpenChange={setSearchOpen} />
    </div>
  );
}
