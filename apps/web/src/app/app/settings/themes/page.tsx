"use client";

import { MonitorCog } from "lucide-react";
import { Logo } from "@/components/brand/Logo";
import { CheckGlyph } from "@/components/glyphs";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/field";
import { Progress } from "@/components/ui/progress";
import { SegmentedControl } from "@/components/ui/slider";
import { Toggle } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils/cn";
import {
  ACCENTS,
  MOTION_PREFERENCES,
  THEMES,
  THEME_ACCENT,
  THEME_MAP,
  type AccentPreference,
  type MotionPreference,
  type ThemeId,
} from "@/lib/design/themes";
import { useMounted } from "@/lib/hooks/use-mounted";
import { useThemeStore } from "@/stores/theme-store";

export default function ThemesPage() {
  const mounted = useMounted();
  const theme = useThemeStore((state) => state.theme);
  const accent = useThemeStore((state) => state.accent);
  const motion = useThemeStore((state) => state.motion);
  const setTheme = useThemeStore((state) => state.setTheme);
  const setAccent = useThemeStore((state) => state.setAccent);
  const setMotion = useThemeStore((state) => state.setMotion);

  const activeTheme: ThemeId = mounted ? theme : "obsidian-intelligence";
  const activeAccent: AccentPreference = mounted ? accent : "theme";
  const activeMotion: MotionPreference = mounted ? motion : "system";

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Themes"
        description="Appearance is stored on this device and applied without a reload. Every theme defines its own surfaces, text, borders, actions, states and elevation."
        actions={
          <Badge tone="outline" size="sm">
            {THEME_MAP[activeTheme].name}
          </Badge>
        }
      />

      <section aria-labelledby="theme-heading" className="flex flex-col gap-3">
        <div className="flex items-baseline justify-between">
          <h2 id="theme-heading" className="text-heading text-ink">
            Palette
          </h2>
          <span className="text-caption text-ink-muted">6 themes · live preview</span>
        </div>

        <div role="radiogroup" aria-label="Theme" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {THEMES.map((definition) => {
            const selected = definition.id === activeTheme;
            return (
              <button
                key={definition.id}
                type="button"
                role="radio"
                aria-checked={selected}
                data-theme-option={definition.id}
                onClick={() => setTheme(definition.id)}
                className={cn(
                  "flex flex-col gap-3 rounded-lg border p-3 text-left transition-colors duration-fast",
                  selected
                    ? "border-line-focus bg-surface-secondary"
                    : "border-line bg-surface-elevated hover:border-line-strong",
                )}
              >
                <span
                  aria-hidden="true"
                  className="flex h-20 w-full items-end gap-1 overflow-hidden rounded-md border border-line-subtle p-2"
                  style={{ backgroundColor: definition.preview.background }}
                >
                  <span
                    className="h-full flex-1 rounded-sm"
                    style={{ backgroundColor: definition.preview.surface }}
                  />
                  <span className="flex flex-1 flex-col gap-1">
                    <span
                      className="h-2 w-3/4 rounded-full"
                      style={{ backgroundColor: definition.preview.text, opacity: 0.85 }}
                    />
                    <span
                      className="h-2 w-1/2 rounded-full"
                      style={{ backgroundColor: definition.preview.accent }}
                    />
                    <span
                      className="h-2 w-2/3 rounded-full"
                      style={{ backgroundColor: definition.preview.secondary, opacity: 0.8 }}
                    />
                  </span>
                </span>

                <span className="flex items-start justify-between gap-2">
                  <span className="flex flex-col gap-0.5">
                    <span className="flex items-center gap-1.5 text-body font-medium text-ink">
                      {definition.name}
                      {selected ? (
                        <CheckGlyph size={14} className="text-accent-ink" />
                      ) : null}
                    </span>
                    <span className="text-caption text-ink-muted">{definition.description}</span>
                  </span>
                  <Badge tone={definition.accessibilityFirst ? "info" : "neutral"} size="sm">
                    {definition.scheme}
                  </Badge>
                </span>
              </button>
            );
          })}
        </div>
      </section>

      <section aria-labelledby="identity-heading" className="flex flex-col gap-3">
        <div className="flex items-baseline justify-between">
          <h2 id="identity-heading" className="text-heading text-ink">
            Identity across themes
          </h2>
          <span className="text-caption text-ink-muted">
            The mark is colour-safe on every surface
          </span>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {THEMES.map((definition) => (
            <figure
              key={definition.id}
              className="flex flex-col overflow-hidden rounded-lg border border-line"
            >
              <div
                className="flex h-24 items-center justify-center gap-3 px-4"
                style={{ backgroundColor: definition.preview.background }}
              >
                <Logo variant="horizontal" height={30} />
                <span className="h-8 w-px bg-[#94A3B8]/40" aria-hidden="true" />
                <span
                  className="font-display text-[11px] font-semibold tracking-[0.16em]"
                  style={{ color: definition.preview.text }}
                >
                  MONO
                </span>
              </div>
              <div
                className="flex h-12 items-center justify-between gap-3 px-4"
                style={{ backgroundColor: definition.preview.surface }}
              >
                <Logo
                  variant="mono"
                  height={18}
                  className="shrink-0"
                  style={{ color: definition.preview.text }}
                />
                <Logo variant="symbol" height={20} />
              </div>
              <figcaption className="flex items-center justify-between gap-2 border-t border-line bg-surface-elevated px-3 py-2 text-caption text-ink-muted">
                <span className="truncate text-ink-secondary">{definition.name}</span>
                <span className="font-mono text-[10px]">{definition.scheme}</span>
              </figcaption>
            </figure>
          ))}
        </div>
        <p className="text-caption text-ink-muted">
          Primary lockups keep their authored ink; the mono variant inherits the surface colour so it
          stays legible where a theme overrides text tokens.
        </p>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Accent</CardTitle>
            <CardDescription>
              Accent swaps the action family without changing the theme surfaces.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div role="radiogroup" aria-label="Accent" className="flex flex-wrap gap-2">
              <button
                type="button"
                role="radio"
                aria-checked={activeAccent === "theme"}
                onClick={() => setAccent("theme")}
                className={cn(
                  "flex items-center gap-2 rounded-md border p-2 pr-3 text-caption transition-colors duration-fast",
                  activeAccent === "theme"
                    ? "border-line-focus bg-surface-secondary text-ink"
                    : "border-line text-ink-muted hover:border-line-strong hover:text-ink-secondary",
                )}
              >
                <span
                  aria-hidden="true"
                  className="size-5 rounded-full border border-line-strong"
                  style={{
                    background:
                      ACCENTS.find((candidate) => candidate.id === THEME_ACCENT[activeTheme])
                        ?.gradient ?? "var(--gradient-primary)",
                  }}
                />
                Theme default
              </button>
              {ACCENTS.map((candidate) => {
                const selected = candidate.id === activeAccent;
                return (
                  <button
                    key={candidate.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    aria-label={candidate.name}
                    onClick={() => setAccent(candidate.id)}
                    className={cn(
                      "flex items-center gap-2 rounded-md border p-2 pr-3 text-caption transition-colors duration-fast",
                      selected
                        ? "border-line-focus bg-surface-secondary text-ink"
                        : "border-line text-ink-muted hover:border-line-strong hover:text-ink-secondary",
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className="size-5 rounded-full border border-line-strong"
                      style={{ background: candidate.gradient }}
                    />
                    {candidate.name}
                  </button>
                );
              })}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Motion</CardTitle>
            <CardDescription>
              System follows the OS preference. Reduced caps every transition at 1ms.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <SegmentedControl
              ariaLabel="Motion preference"
              options={MOTION_PREFERENCES.map((preference) => ({
                value: preference,
                label: preference === "system" ? "System" : preference === "reduced" ? "Reduced" : "Full",
              }))}
              value={activeMotion}
              onValueChange={setMotion}
            />
            <p className="text-caption text-ink-muted">
              Theme default keeps {THEME_MAP[activeTheme].name}&apos;s own accent (
              {THEME_ACCENT[activeTheme]}). Picking an accent overrides it for every theme.
            </p>
            <p className="flex items-center gap-2 text-caption text-ink-muted">
              <MonitorCog aria-hidden="true" className="size-3.5" />
              Current theme motion intensity: {THEME_MAP[activeTheme].motionIntensity.toFixed(2)}
            </p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Live preview</CardTitle>
          <CardDescription>
            These controls render with the tokens currently applied to the document.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap gap-2">
              <Button size="sm">Primary</Button>
              <Button size="sm" variant="secondary">
                Secondary
              </Button>
              <Button size="sm" variant="ghost">
                Ghost
              </Button>
              <Button size="sm" variant="destructive">
                Destructive
              </Button>
            </div>
            <div className="flex flex-wrap gap-2">
              <Badge tone="accent">Accent</Badge>
              <Badge tone="success">Success</Badge>
              <Badge tone="warning">Warning</Badge>
              <Badge tone="danger">Danger</Badge>
              <Badge tone="info">Information</Badge>
            </div>
          </div>
          <div className="flex flex-col gap-3">
            <Input label="Input" placeholder="Type here" hint="Focus ring uses the theme focus token." />
            <Progress label="Progress" value={62} />
            <Toggle
              checked
              onCheckedChange={() => undefined}
              label="Toggle"
              description="Switch styling is tokenised."
            />
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
