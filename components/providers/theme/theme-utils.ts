/**
 * Theme Utilities
 *
 * Utility functions for theme handling, DOM manipulation, and system preference detection.
 *
 * The module lives in `lib/ui/theme/theme-client.ts`, which the Angular app
 * shares (5.0 port, spec 2 §5.3); this file re-exports it for the React provider.
 */

export {
  applyThemeToDom,
  fetchAvailableThemes,
  fetchThemePreference,
  fetchThemeTokens,
  getSystemDarkModePreference,
  resolveColorMode,
  saveThemePreference,
  setupSystemPreferenceListener,
} from '@/lib/ui/theme/theme-client';
export type { LoadedThemeTokens } from '@/lib/ui/theme/theme-client';
