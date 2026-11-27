import type { Metadata, Viewport } from "next";
import { Inter, JetBrains_Mono, Space_Grotesk } from "next/font/google";
import "@/styles/globals.css";
import { AppProviders } from "@/components/providers/app-providers";
import { THEME_BOOT_SCRIPT } from "@/lib/design/boot-script";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

const spaceGrotesk = Space_Grotesk({
  subsets: ["latin"],
  variable: "--font-space-grotesk",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains-mono",
  display: "swap",
});

const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";

export const metadata: Metadata = {
  metadataBase: new URL(appUrl),
  title: {
    default: "AURELITH — Hybrid Intelligence Operating Environment",
    template: "%s · AURELITH",
  },
  description:
    "AURELITH runs local and cloud intelligence side by side, with agentic workflows, durable knowledge and an auditable record of every execution.",
  applicationName: "AURELITH",
  authors: [{ name: "AI Azimara" }],
  icons: {
    icon: [{ url: "/symbol-64.png", sizes: "64x64", type: "image/png" }, { url: "/favicon.ico" }],
    apple: [{ url: "/app-icon-192.png", sizes: "192x192", type: "image/png" }],
  },
  openGraph: {
    type: "website",
    siteName: "AURELITH",
    title: "AURELITH — Hybrid Intelligence Operating Environment",
    description:
      "Local AI when it must stay private, cloud AI when it must scale, and one operating environment over both.",
    url: appUrl,
    images: [
      {
        url: "/og-card.png",
        width: 1200,
        height: 630,
        alt: "AURELITH — Hybrid Intelligence Operating Environment",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "AURELITH — Hybrid Intelligence Operating Environment",
    description: "Local AI when it must stay private, cloud AI when it must scale.",
    images: ["/og-card.png"],
  },
  robots: { index: true, follow: true },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#090D16" },
    { media: "(prefers-color-scheme: light)", color: "#F4F7FB" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      data-theme="obsidian-intelligence"
      data-accent="cyan"
      data-motion="full"
      className={`${inter.variable} ${spaceGrotesk.variable} ${jetbrainsMono.variable}`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
      </head>
      <body>
        <a
          href="#main"
          className="sr-only rounded-md bg-surface-elevated px-4 py-2 text-label text-ink shadow-lg focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[var(--z-toast)]"
        >
          Skip to content
        </a>
        <AppProviders>{children}</AppProviders>
      </body>
    </html>
  );
}
