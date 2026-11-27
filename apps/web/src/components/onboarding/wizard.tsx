"use client";
/* eslint-disable react-hooks/set-state-in-effect -- step, saved draft and device probe are read from browser storage/APIs once on mount; no server value exists to render. */
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { PageHeader } from "@/components/shell/page-header";
import { Button, Card, CardContent, Select } from "@/components/ui";
import { Input } from "@/components/ui/field";
import { toAurelithError } from "@/lib/domain/errors";
import { localeSchema } from "@/lib/domain/schemas/common";
import { callFunction } from "@/lib/firebase/functions";
import { isFirebaseConfigured } from "@/lib/firebase/config";
import { probeCapabilities, type CapabilityProfile } from "@/lib/inference/capabilities";
import { ROUTING_POLICIES } from "@/lib/inference/router";
import { useThemeStore } from "@/stores/theme-store";
import {
  ACCENTS,
  ACCENT_PREFERENCES,
  MOTION_PREFERENCES,
  THEMES,
  THEME_MAP,
  isAccentPreference,
  isMotionPreference,
  isThemeId,
  type AccentPreference,
  type MotionPreference,
} from "@/lib/design/themes";
import { PROVIDER_CATALOG } from "@/lib/integrations/catalog";
import {
  EMPTY_DRAFT,
  STEPS,
  dismiss,
  isExecutionPolicy,
  markCompleted,
  readDraft,
  readStep,
  writeDraft,
  writeStep,
  type Draft,
  type Step,
} from "@/lib/onboarding/state";

const TZ_FALLBACK = [
  "UTC",
  "Europe/London",
  "Europe/Berlin",
  "America/New_York",
  "America/Los_Angeles",
  "Asia/Dubai",
  "Asia/Singapore",
  "Africa/Nairobi",
  "Australia/Sydney",
];

const MOTION_LABELS: Readonly<Record<MotionPreference, string>> = {
  system: "Follow system",
  reduced: "Reduced",
  full: "Full",
};

const POLICY_LABELS: Readonly<Record<(typeof ROUTING_POLICIES)[number], string>> = {
  "local-only": "Local only",
  "cloud-only": "Cloud only",
  "prefer-local": "Prefer local",
  "prefer-cloud": "Prefer cloud",
  auto: "Automatic",
  "privacy-restricted": "Privacy restricted",
  "org-controlled": "Organization controlled",
};

function supportedTimeZones(): readonly string[] {
  try {
    if (typeof Intl.supportedValuesOf !== "function") return TZ_FALLBACK;
    const zones = Intl.supportedValuesOf("timeZone");
    return zones.length > 0 ? zones : TZ_FALLBACK;
  } catch {
    // Older engines expose supportedValuesOf but not every key; the fixed list is honest.
    return TZ_FALLBACK;
  }
}

function accentLabel(preference: AccentPreference): string {
  if (preference === "theme") return "Theme default";
  return ACCENTS.find((accent) => accent.id === preference)?.name ?? preference;
}

export function OnboardingWizard() {
  const router = useRouter();
  const theme = useThemeStore();
  const mounted = useRef(true);
  const [step, setStep] = useState<Step>("profile");
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [timeZones, setTimeZones] = useState<readonly string[]>(TZ_FALLBACK);
  const [caps, setCaps] = useState<CapabilityProfile | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [serverSaved, setServerSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get("step");
    const next =
      requested !== null && (STEPS as readonly string[]).includes(requested)
        ? (requested as Step)
        : readStep();
    setDraft(readDraft());
    setTimeZones(supportedTimeZones());
    setStep(next);
  }, []);

  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  const runProbe = useCallback(() => {
    setCaps(null);
    setProbeError(null);
    void probeCapabilities()
      .then((profile) => {
        if (mounted.current) setCaps(profile);
      })
      .catch((caught: unknown) => {
        if (!mounted.current) return;
        setProbeError(
          toAurelithError(caught, { context: { operation: "probeCapabilities" } }).definition
            .explanation,
        );
      });
  }, []);

  useEffect(() => {
    runProbe();
  }, [runProbe]);

  const update = (patch: Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...patch }));
  };

  const idx = STEPS.indexOf(step);
  const go = (next: Step) => {
    writeDraft(draft);
    writeStep(next);
    setStep(next);
    router.replace(`/onboarding?step=${next}`);
  };
  const skip = () => {
    dismiss();
    router.push("/app");
  };

  const localeValid = localeSchema.safeParse(draft.locale).success;
  const scheme = THEME_MAP[draft.theme].scheme;
  const themeName = THEMES.find((entry) => entry.id === draft.theme)?.name ?? draft.theme;

  const finish = async () => {
    setSaving(true);
    setError(null);
    try {
      // The callable accepts locale, timeZone, a light/dark scheme and a boolean
      // reduced-motion flag; it has no field for palette, accent or completion.
      const reduceMotion =
        draft.reducedMotion === "system"
          ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
          : draft.reducedMotion === "reduced";
      if (isFirebaseConfigured) {
        await callFunction("setUserPreferences", {
          preferences: {
            locale: draft.locale,
            timeZone: draft.timeZone,
            theme: scheme,
            reducedMotion: reduceMotion,
          },
        });
        setServerSaved(true);
      }
      theme.setTheme(draft.theme);
      theme.setAccent(draft.accent);
      theme.setMotion(draft.reducedMotion);
      writeDraft(draft);
      markCompleted();
      go("complete");
    } catch (caught) {
      const message = toAurelithError(caught, { context: { operation: "setUserPreferences" } })
        .definition.explanation;
      setError(`${message} Your answers are kept on this device; retry below.`);
    } finally {
      setSaving(false);
    }
  };

  const webgpuLine =
    caps === null
      ? probeError === null
        ? "probing…"
        : "unknown (probe failed)"
      : caps.webgpu
        ? "available"
        : "unavailable";
  const webgpuDetail =
    caps === null
      ? probeError === null
        ? "checking"
        : "re-check to try again"
      : caps.webgpu
        ? "on-device model can run"
        : "falls back to cloud or WASM";
  const onDeviceLine =
    caps === null
      ? probeError === null
        ? "probing…"
        : "unknown (probe failed)"
      : caps.onDevice.availability;
  const onDeviceDetail =
    caps === null
      ? probeError === null
        ? "checking"
        : "the browser may still expose a model; re-check"
      : caps.onDevice.reason;

  const zoneOptions = [...new Set([draft.timeZone, ...timeZones])].map((zone) => ({
    value: zone,
    label: zone,
  }));

  return (
    <div className="mx-auto flex min-h-dvh max-w-2xl flex-col gap-6 px-4 py-10">
      <PageHeader title="Set up AURELITH" description={`Step ${idx + 1} of ${STEPS.length} · ${step}`} />
      <div className="flex flex-wrap gap-2">
        <Button variant="ghost" size="sm" onClick={skip}>
          Skip for now
        </Button>
      </div>
      <Card>
        <CardContent className="flex flex-col gap-4 pt-4">
          {step === "profile" ? (
            <>
              <Input
                label="Display name"
                value={draft.displayName}
                onChange={(e) => update({ displayName: e.target.value })}
                hint="Kept on this device; this step does not sync a display name."
              />
              <Input
                label="Locale (BCP-47)"
                value={draft.locale}
                onChange={(e) => update({ locale: e.target.value })}
                {...(localeValid ? {} : { error: "Expected a BCP-47 tag such as en or en-GB." })}
              />
              <Select
                label="Time zone (IANA)"
                value={draft.timeZone}
                onChange={(e) => update({ timeZone: e.target.value })}
                options={zoneOptions}
              />
              <Button onClick={() => go("preferences")} disabled={!localeValid}>
                Continue
              </Button>
            </>
          ) : null}

          {step === "preferences" ? (
            <>
              <Select
                label="Theme palette"
                value={draft.theme}
                onChange={(e) => {
                  if (isThemeId(e.target.value)) update({ theme: e.target.value });
                }}
                options={THEMES.map((entry) => ({
                  value: entry.id,
                  label: `${entry.name} (${entry.scheme})`,
                }))}
                hint="Applied on this device. The server profile stores only the light/dark scheme."
              />
              <Select
                label="Accent"
                value={draft.accent}
                onChange={(e) => {
                  if (isAccentPreference(e.target.value)) update({ accent: e.target.value });
                }}
                options={ACCENT_PREFERENCES.map((preference) => ({
                  value: preference,
                  label: accentLabel(preference),
                }))}
                hint="Applied on this device; the server profile has no accent field."
              />
              <Select
                label="Reduced motion"
                value={draft.reducedMotion}
                onChange={(e) => {
                  if (isMotionPreference(e.target.value)) update({ reducedMotion: e.target.value });
                }}
                options={MOTION_PREFERENCES.map((preference) => ({
                  value: preference,
                  label: MOTION_LABELS[preference],
                }))}
                hint="The server profile stores this as a boolean; “Follow system” resolves at save time."
              />
              <Select
                label="Default execution policy (preview)"
                value={draft.executionPolicy}
                onChange={(e) => {
                  if (isExecutionPolicy(e.target.value)) update({ executionPolicy: e.target.value });
                }}
                options={ROUTING_POLICIES.map((policy) => ({
                  value: policy,
                  label: POLICY_LABELS[policy],
                }))}
                hint="Preview of the policy ids the router accepts; kept on this device, not saved to the server."
              />
              <div className="flex gap-2">
                <Button variant="ghost" onClick={() => go("profile")}>
                  Back
                </Button>
                <Button onClick={() => go("privacy")}>Continue</Button>
              </div>
            </>
          ) : null}

          {step === "privacy" ? (
            <>
              <label className="flex items-start gap-2 text-body-sm">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={draft.retentionAck}
                  onChange={(e) => update({ retentionAck: e.target.checked })}
                />
                <span>I understand the retention window purges older documents and runs.</span>
              </label>
              <label className="flex items-start gap-2 text-body-sm">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={draft.analyticsOptOut}
                  onChange={(e) => update({ analyticsOptOut: e.target.checked })}
                />
                <span>Opt out of product analytics where permitted.</span>
              </label>
              <p className="text-body-sm text-ink-muted">
                Local: the on-device model, when available, keeps prompts and generated text on this
                device. Cloud: AI Logic inference sends the prompt and context to the configured
                provider. Storage: conversations and collections live in IndexedDB here and in your
                organization&apos;s Firestore when synced.
              </p>
              <div className="flex gap-2">
                <Button variant="ghost" onClick={() => go("preferences")}>
                  Back
                </Button>
                <Button onClick={() => go("device")}>Continue</Button>
              </div>
            </>
          ) : null}

          {step === "device" ? (
            <>
              {probeError === null ? null : (
                <p role="alert" className="text-body-sm text-danger">
                  Capability probe failed: {probeError}. The lines below say unknown rather than
                  guessing.
                </p>
              )}
              <p className="text-body-sm">
                WebGPU: {webgpuLine} — {webgpuDetail}.
              </p>
              <p className="text-body-sm">
                On-device model: {onDeviceLine} — {onDeviceDetail}.
              </p>
              <p className="text-body-sm">
                Memory / cores: {caps?.memoryGB ?? "no data"} GB / {caps?.cores ?? "no data"} — bounds
                local context significantly when low.
              </p>
              <p className="text-body-sm">
                Browser: {caps?.browser ?? (probeError === null ? "probing…" : "unknown")} on{" "}
                {caps?.platform ?? "unknown"}.
              </p>
              <div className="flex gap-2">
                <Button variant="secondary" onClick={() => runProbe()}>
                  Re-check
                </Button>
                <Button variant="ghost" onClick={() => go("privacy")}>
                  Back
                </Button>
                <Button onClick={() => go("integrations")}>Continue</Button>
              </div>
            </>
          ) : null}

          {step === "integrations" ? (
            <>
              <ul className="flex flex-col gap-2 text-body-sm">
                {PROVIDER_CATALOG.map((provider) => (
                  <li key={provider.providerId}>
                    <strong>{provider.name}</strong>: {provider.dataLeaves}
                  </li>
                ))}
              </ul>
              <p className="text-body-sm text-ink-muted">
                Nothing is connected from onboarding.{" "}
                <Link href="/app/integrations/catalog" className="underline">
                  Open the catalog
                </Link>{" "}
                after setup.
              </p>
              <div className="flex gap-2">
                <Button variant="ghost" onClick={() => go("device")}>
                  Back
                </Button>
                <Button onClick={() => void finish()} loading={saving}>
                  Finish setup
                </Button>
              </div>
              {error === null ? null : (
                <p role="alert" className="text-caption text-danger">
                  {error}
                </p>
              )}
            </>
          ) : null}

          {step === "complete" ? (
            <>
              {serverSaved ? (
                <p className="text-body-sm">
                  Server profile updated: locale {draft.locale}, time zone {draft.timeZone}, colour
                  scheme {scheme}, reduced motion{" "}
                  {draft.reducedMotion === "system" ? "from system preference" : draft.reducedMotion}.
                </p>
              ) : (
                <p className="text-body-sm">
                  No server was contacted: Firebase is not configured in this build, so nothing left
                  this device.
                </p>
              )}
              <p className="text-body-sm">
                On this device: palette {themeName}, accent {accentLabel(draft.accent)}, motion{" "}
                {MOTION_LABELS[draft.reducedMotion]}, execution policy {draft.executionPolicy},
                analytics opt-out {draft.analyticsOptOut ? "on" : "off"}, retention acknowledgement{" "}
                {draft.retentionAck ? "recorded" : "not given"}.
              </p>
              <p className="text-caption text-ink-muted">
                Setup completion is stored in this browser only. The server profile has no
                preferences-completion field, so another device or a cleared browser runs setup again.
              </p>
              <Button onClick={() => router.push("/app")}>Enter workspace</Button>
            </>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
