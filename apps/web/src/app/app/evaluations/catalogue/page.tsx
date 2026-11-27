import type { Metadata } from "next";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { CatalogueErrorDemo } from "@/components/evaluations/catalogue-error-demo";
import { Progress } from "@/components/ui/progress";
import { SkeletonText } from "@/components/ui/skeleton";
import { ACCENTS, THEMES } from "@/lib/design/themes";
import { FALLBACK_SCENE_PALETTE } from "@/lib/design/scene-palette";

export const metadata: Metadata = {
  title: "Component catalogue",
  description: "Static AURELITH component and theme catalogue.",
};

export default function CataloguePage() {
  return (
    <div className="flex flex-col gap-6">
      <header>
        <h1 className="text-title text-ink">Component catalogue</h1>
        <p className="mt-2 text-body text-ink-secondary">
          Static, dependency-free review of shipped primitives and theme-to-scene color mapping.
        </p>
      </header>
      <section aria-labelledby="actions-heading" className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Actions and status</CardTitle>
            <CardDescription>
              Keyboard-focusable native buttons and semantic badges.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap items-center gap-3">
            <Button>Primary action</Button>
            <Button variant="secondary">Secondary</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="destructive">Destructive</Button>
            <Button loading>Working</Button>
            <Badge tone="success">Succeeded</Badge>
            <Badge tone="warning">Degraded</Badge>
            <Badge tone="danger">Failed</Badge>
            <div className="w-full">
              <Progress value={65} label="Example completion" />
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Loading and empty states</CardTitle>
            <CardDescription>Fallbacks preserve layout and communicate status.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <SkeletonText lines={3} />
            <EmptyState
              title="No evaluations yet"
              description="Run the retrieval harness to produce a measured dataset result."
              compact
            />
          </CardContent>
        </Card>
      </section>
      <Card>
        <CardHeader>
          <CardTitle>Actionable error state</CardTitle>
          <CardDescription>
            Stable code, explanation, recovery step and a retry only when meaningful.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <CatalogueErrorDemo />
        </CardContent>
      </Card>
      <section aria-labelledby="themes-heading">
        <h2 id="themes-heading" className="mb-3 text-section text-ink">
          Themes
        </h2>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {THEMES.map((theme) => (
            <Card key={theme.id}>
              <CardHeader>
                <CardTitle>{theme.name}</CardTitle>
                <CardDescription>{theme.description}</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="flex h-16 overflow-hidden rounded-sm border border-line">
                  {[
                    theme.preview.background,
                    theme.preview.surface,
                    theme.preview.text,
                    theme.preview.accent,
                    theme.preview.secondary,
                  ].map((color) => (
                    <span key={color} className="flex-1" style={{ backgroundColor: color }} />
                  ))}
                </div>
                <p className="mt-3 font-mono text-caption text-ink-muted">
                  {theme.id} · {theme.scheme}
                </p>
              </CardContent>
            </Card>
          ))}
        </div>
      </section>
      <section aria-labelledby="palette-heading">
        <h2 id="palette-heading" className="mb-3 text-section text-ink">
          Scene palette contract
        </h2>
        <p className="mb-3 text-body text-ink-secondary">
          The live scene reads these semantic CSS tokens and observes theme/accent attribute
          changes.
        </p>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {Object.entries(FALLBACK_SCENE_PALETTE).map(([role, color]) => (
            <div key={role} className="flex items-center gap-3 rounded-md border border-line p-3">
              <span
                className="size-10 rounded-sm border border-line"
                style={{ backgroundColor: color }}
              />
              <div>
                <p className="text-label font-medium text-ink">{role}</p>
                <p className="font-mono text-caption text-ink-muted">{color}</p>
              </div>
            </div>
          ))}
        </div>
        <p className="mt-4 text-caption text-ink-muted">
          Approved accent overrides: {ACCENTS.map((accent) => accent.name).join(", ")}.
        </p>
      </section>
    </div>
  );
}
