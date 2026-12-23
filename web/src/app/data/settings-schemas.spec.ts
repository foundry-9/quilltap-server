/**
 * The settings schemas in the browser's bundle: `lib/schemas/settings.types.ts`
 * and what it imports hold no server module, so a settings card may parse and
 * type its values with them.
 */

import { ColorModeSchema, ThemePreferenceSchema } from '@/lib/schemas/theme-preference.types';
import { InstanceSettingsSchema } from '@/lib/schemas/settings.types';

describe('the settings schemas', () => {
  it('load here and read a theme preference', () => {
    expect(ColorModeSchema.options).toEqual(['light', 'dark', 'system']);
    expect(ThemePreferenceSchema.parse({ activeThemeId: 'art-deco', showNavThemeSelector: true })).toEqual({
      activeThemeId: 'art-deco',
      colorMode: 'system',
    });
    expect(ThemePreferenceSchema.safeParse({ colorMode: 'sepia' }).success).toBe(false);
  });

  it('carry the theme preference in the settings row, with its default', () => {
    expect(InstanceSettingsSchema.pick({ themePreference: true }).parse({}).themePreference).toEqual({ activeThemeId: null, colorMode: 'system' });
  });
});
