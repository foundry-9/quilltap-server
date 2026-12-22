/**
 * Theme Provider Types
 *
 * TypeScript interfaces and types for the Quilltap theming system.
 */

import type { ColorMode, SubsystemOverride, ThemePreference } from '@/lib/themes/types';
import type { RefusedTheme } from '@/lib/themes/refused';
import type { ThemePreview } from '@/lib/themes/editor-model';
// The shapes of the theme routes' answers live in `lib/ui/theme/types.ts`,
// which the Angular app shares (5.0 port).
import type { ThemeSummary } from '@/lib/ui/theme/types';

export type {
  ThemeSummary,
  ThemeFont,
  ThemeIcon,
  ThemeTokensResponse,
  ThemesListResponse,
} from '@/lib/ui/theme/types';

/**
 * Theme context value provided to consumers
 */
export interface ThemeContextValue {
  /** Currently active theme ID (null = default theme) */
  activeThemeId: string | null;

  /** User's color mode preference */
  colorMode: ColorMode;

  /** Resolved color mode after applying system preference */
  resolvedColorMode: 'light' | 'dark';

  /** List of available themes */
  availableThemes: ThemeSummary[];

  /** The default theme's own entry: its swatches and heading font come from the registry defaults (null until loaded) */
  defaultTheme: ThemeSummary | null;

  /** Themes found but not worn: made for an earlier Quilltap */
  refusedThemes: RefusedTheme[];

  /** Changes whenever the injected theme CSS changes (a cache key for theme-coloured renders) */
  themeRevision: number;

  /** Whether theme data is still loading */
  isLoading: boolean;

  /** Any error that occurred during theme loading */
  error: string | null;

  /** Subsystem display overrides from the active theme (null = no overrides) */
  subsystems: Record<string, SubsystemOverride> | null;

  /** Set the active theme by ID (null for default) */
  setTheme: (themeId: string | null) => Promise<void>;

  /** Set the color mode preference */
  setColorMode: (mode: ColorMode) => Promise<void>;

  /** Refresh available themes list */
  refreshThemes: () => Promise<void>;

  /**
   * The theme being previewed in place of the worn one (the theme editor's
   * live preview), or null. `activeThemeId` and the stored preference are
   * untouched while it is set.
   */
  preview: { themeId: string } | null;

  /**
   * Show `value` in place of the worn theme, or (null) restore the worn theme
   * without a fetch. The only way a preview reaches the DOM: it goes through
   * the same `<style>` element and `<html>` attributes as the worn theme.
   */
  setPreview: (value: ThemePreview | null) => void;

  /**
   * The notice that the preferred theme could not be worn and the default
   * stands in, waiting to be shown (once per browser, per theme), or null.
   * `ThemeFallbackNotice` shows it inside the workspace.
   */
  fallbackNotice: string | null;

  /** Marks the fallback notice as shown. */
  clearFallbackNotice: () => void;
}

/**
 * Props for ThemeProvider component
 */
export interface ThemeProviderProps {
  children: React.ReactNode;
  /** Initial theme preference (for SSR hydration) */
  initialPreference?: ThemePreference;
}
