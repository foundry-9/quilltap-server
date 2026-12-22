/**
 * What the theme routes answer with, as the browser reads it: a theme's entry
 * in the list, and a theme's compiled CSS with its choices and features.
 * Shared by React's theme provider (`components/providers/theme/`) and the
 * Angular app's theme service (5.0 port).
 *
 * @module lib/ui/theme/types
 */

import type { SubsystemOverride } from '@/lib/themes/types';
import type { RefusedTheme } from '@/lib/themes/refused';
import type { ThemeFeatureFlags } from '@/lib/themes/feature-attributes';

/**
 * Theme summary for display in theme picker
 */
export interface ThemeSummary {
  id: string;
  name: string;
  description?: string;
  preview?: string;
  supportsDarkMode: boolean;
  tags?: string[];
  isDefault?: boolean;
  /** How this theme was loaded: a bundle, or the built-in default */
  source?: 'bundle' | 'default';
  previewColors?: {
    light: { background: string; primary: string; secondary: string; accent: string };
    dark: { background: string; primary: string; secondary: string; accent: string };
  };
  /** Heading font for theme preview in selector */
  headingFont?: {
    /** CSS font-family value */
    family: string;
    /** URL to load the font (for custom fonts) */
    url?: string;
  };
}

/**
 * Font configuration from theme
 */
export interface ThemeFont {
  family: string;
  src: string;
  weight?: string;
  style?: string;
  display?: 'auto' | 'block' | 'swap' | 'fallback' | 'optional';
}

/**
 * Per-icon override from theme (resolved asset URL)
 */
export interface ThemeIcon {
  /** Canonical icon name (must match an app IconName to take effect) */
  name: string;
  /** Resolved asset URL (svg or webp) */
  src: string;
}

/**
 * Response from the theme tokens API: the theme's CSS compiled and validated
 * server-side (font faces, tokens, icons, scoped custom CSS, in injection
 * order), its choices and the features it switches on. The default theme's
 * CSS is empty.
 */
export interface ThemeTokensResponse {
  css: string;
  choices: Record<string, string>;
  features: ThemeFeatureFlags;
  fonts?: ThemeFont[];
  icons?: ThemeIcon[];
  subsystems?: Record<string, SubsystemOverride>;
}

/**
 * Response from themes list API
 */
export interface ThemesListResponse {
  themes: ThemeSummary[];
  refused?: RefusedTheme[];
  stats?: Record<string, unknown>;
}
