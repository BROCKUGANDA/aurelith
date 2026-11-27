"use client";

import Link from "next/link";
import { useState } from "react";
import { Logo } from "@/components/brand/Logo";
import { CloseGlyph, MenuGlyph } from "@/components/glyphs";
import { ThemeSwitcher } from "@/components/shell/theme-switcher";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";

const NAV_LINKS = [
  { href: "/product", label: "Product" },
  { href: "/how-it-works", label: "How it works" },
  { href: "/enterprise", label: "Enterprise" },
  { href: "/pricing", label: "Pricing" },
  { href: "/docs", label: "Docs" },
] as const;

export function PublicHeader() {
  const [open, setOpen] = useState(false);

  return (
    <header className="sticky top-0 z-[var(--z-sticky)] border-b border-line-subtle bg-surface/80 backdrop-blur-md">
      <div className="mx-auto flex h-16 w-full max-w-[var(--layout-content)] items-center gap-4 px-4 sm:px-6">
        <Link href="/" aria-label="AURELITH home" className="shrink-0">
          <Logo variant="horizontal" height={28} />
        </Link>

        <nav aria-label="Main" className="ml-6 hidden items-center gap-1 md:flex">
          {NAV_LINKS.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className="rounded-sm px-2.5 py-1.5 text-label text-ink-muted transition-colors duration-fast hover:bg-surface-secondary hover:text-ink"
            >
              {link.label}
            </Link>
          ))}
        </nav>

        <div className="ml-auto flex items-center gap-2">
          <div className="hidden sm:block">
            <ThemeSwitcher compact />
          </div>
          <Link href="/auth/sign-in" className="hidden sm:inline-flex">
            <Button variant="ghost" size="sm">
              Sign in
            </Button>
          </Link>
          <Link href="/app">
            <Button size="sm">Open workspace</Button>
          </Link>
          <IconButton
            label={open ? "Close menu" : "Open menu"}
            icon={open ? <CloseGlyph size={18} /> : <MenuGlyph size={18} />}
            onClick={() => setOpen((value) => !value)}
            className="md:hidden"
          />
        </div>
      </div>

      {open ? (
        <nav aria-label="Mobile" className="border-t border-line-subtle px-4 py-3 md:hidden">
          <ul className="flex flex-col gap-1">
            {NAV_LINKS.map((link) => (
              <li key={link.href}>
                <Link
                  href={link.href}
                  onClick={() => setOpen(false)}
                  className="block rounded-sm px-2 py-2 text-body text-ink-secondary hover:bg-surface-secondary"
                >
                  {link.label}
                </Link>
              </li>
            ))}
            <li>
              <Link
                href="/auth/sign-in"
                onClick={() => setOpen(false)}
                className="block rounded-sm px-2 py-2 text-body text-ink-secondary hover:bg-surface-secondary"
              >
                Sign in
              </Link>
            </li>
          </ul>
        </nav>
      ) : null}
    </header>
  );
}
