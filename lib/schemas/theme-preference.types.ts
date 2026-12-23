/**
 * The operator's theme preference: which theme is worn, and in which colour
 * mode. Stored in chat_settings.
 *
 * Imports nothing but zod: `common.types.ts` re-exports it, so every schema
 * that reads `common.types.ts` (the settings row among them) reaches the
 * browser with it. `lib/themes/types.ts` re-exports it too.
 *
 * @module schemas/theme-preference.types
 */

import { z } from 'zod';

/**
 * Color mode options
 */
export const ColorModeSchema = z.enum(['light', 'dark', 'system']);
export type ColorMode = z.infer<typeof ColorModeSchema>;

/**
 * User theme preference schema
 *
 * Stored in chat_settings to persist user's theme choices.
 */
export const ThemePreferenceSchema = z.object({
  /** Active theme plugin ID (null = default theme) */
  activeThemeId: z.string().nullable().default(null),

  /** Color mode preference */
  colorMode: ColorModeSchema.default('system'),

  /** Custom token overrides (user tweaks on top of selected theme) */
  customOverrides: z.record(z.string(), z.string()).optional(),

  // `showNavThemeSelector` was retired in 4.14 (the theme picker is always in
  // the rail's Studio menu). A stored or backed-up preference carrying it
  // still parses: the key is stripped.
});

export type ThemePreference = z.infer<typeof ThemePreferenceSchema>;
