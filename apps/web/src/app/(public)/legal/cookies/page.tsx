import type { Metadata } from "next";
import Link from "next/link";
import { ContentSection, DataTable, PageIntro, Prose, RelatedLinks } from "@/components/marketing/page-parts";

export const metadata: Metadata = {
  title: "Cookie notice",
  description:
    "The local storage keys and cookies AURELITH uses, what each one is for, and how to clear them.",
};

export default function CookiesPage() {
  return (
    <main id="main" tabIndex={-1}>
      <PageIntro
        eyebrow="Legal"
        title="Cookie and storage notice"
        lead="AURELITH does not use advertising or tracking cookies. It does use browser storage to keep preferences, resume setup and remember that you signed in — the exact keys are listed here."
      >
        <p className="text-caption text-ink-muted">Last updated 26 November 2026.</p>
      </PageIntro>

      <ContentSection
        id="storage"
        title="Storage keys"
        description="Everything below is first-party. None of it is sent to an advertising network."
      >
        <DataTable
          caption="Browser storage used by the application"
          columns={["Key or store", "Type", "Purpose", "Lifetime"]}
          rows={[
            ["aurelith.theme.v1", "localStorage", "Theme, accent and motion preference", "Until changed or cleared"],
            ["aurelith.onboarding.step", "localStorage", "Resumes the setup wizard at the last step", "Until setup completes or storage is cleared"],
            ["aurelith.onboarding.dismissed", "localStorage", "Records that setup was skipped so the gate does not redirect again", "Until cleared"],
            ["aurelith.onboarding.completed", "localStorage", "Records that setup finished on this device", "Until cleared"],
            ["aurelith.onboarding.draft", "localStorage", "Setup answers not yet applied", "Until cleared"],
            ["aurelith.capabilities.v2", "sessionStorage", "Cached device capability probe (WebGPU, Prompt API, memory)", "Current tab session"],
            ["firebaseLocalStorageDb", "IndexedDB", "Firebase Authentication session persistence, when Firebase is configured", "Until sign-out or session expiry"],
          ]}
        />
      </ContentSection>

      <ContentSection
        id="cookies" title="Cookies set by providers" bordered>
        <Prose>
          <p>
            Firebase Authentication may set first-party cookies for its session handling depending
            on the persistence mode and browser. When App Check with reCAPTCHA Enterprise is enabled,
            Google&apos;s attestation script may set its own cookies for the duration of the check.
            Those are set by the provider, not by AURELITH&apos;s own code.
          </p>
          <p>
            No deployment of this codebase adds advertising, affiliate or cross-site tracking
            cookies.
          </p>
        </Prose>
      </ContentSection>

      <ContentSection id="manage" title="Managing them">
        <Prose>
          <p>
            Clear site data in your browser to remove every key above; the consequence is stated
            plainly: you will be signed out, and setup will run again on this device because
            completion is recorded locally only.
          </p>
          <p>
            Theme and motion preferences can be changed in the workspace settings. The{" "}
            <Link href="/legal/privacy" className="text-accent-ink underline underline-offset-4">privacy policy</Link>{" "}
            explains the records kept server-side.
          </p>
        </Prose>
      </ContentSection>

      <RelatedLinks
        links={[
          { href: "/legal/privacy", label: "Privacy policy" },
          { href: "/privacy", label: "Privacy overview" },
          { href: "/terms", label: "Terms" },
        ]}
      />
    </main>
  );
}
