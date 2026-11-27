"use client";

import { CheckGlyph } from "@/components/glyphs";
import { Menu } from "@/components/ui/menu";
import { DEFAULT_THEME_ID, THEMES, THEME_MAP, type ThemeId } from "@/lib/design/themes";
import { useMounted } from "@/lib/hooks/use-mounted";
import { useThemeStore } from "@/stores/theme-store";

export interface ThemeSwitcherProps {
  /** Hides the label, keeping the swatch and chevron. */
  compact?: boolean;
}

export function ThemeSwitcher({ compact = false }: ThemeSwitcherProps) {
  const mounted = useMounted();
  const theme = useThemeStore((state) => state.theme);
  const setTheme = useThemeStore((state) => state.setTheme);

  const current = THEME_MAP[mounted ? theme : DEFAULT_THEME_ID];

  return (
    <Menu
      ariaLabel="Theme"
      triggerLabel="Change theme"
      align="end"
      className="w-auto"
      panelClassName="w-72"
      trigger={
        <>
          <span
            aria-hidden="true"
            className="size-4 rounded-full border border-line-strong"
            style={{
              background: `linear-gradient(135deg, ${current.preview.background} 40%, ${current.preview.accent})`,
            }}
          />
          {compact ? null : (
            <span className="hidden truncate text-label text-ink-secondary sm:inline">
              {current.name}
            </span>
          )}
        </>
      }
      items={THEMES.map((definition) => ({
        id: definition.id,
        label: definition.name,
        description: `${definition.scheme === "dark" ? "Dark" : "Light"}${definition.accessibilityFirst ? " · accessibility-first" : ""}`,
        checked: definition.id === theme,
        icon: (
          <span
            aria-hidden="true"
            className="flex size-5 items-center justify-center rounded-xs border border-line-strong"
            style={{
              background: `linear-gradient(135deg, ${definition.preview.background} 45%, ${definition.preview.accent})`,
            }}
          >
            {definition.id === theme ? (
              <CheckGlyph size={12} style={{ color: definition.preview.text }} />
            ) : null}
          </span>
        ),
        onSelect: () => setTheme(definition.id as ThemeId),
      }))}
    />
  );
}
