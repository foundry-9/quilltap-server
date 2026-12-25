/**
 * What converting a bundle's fonts and images answers, as types only
 * (`./convert-fonts.ts`, `./convert-images.ts`), so the browser can name an
 * install's result without reaching the encoders.
 *
 * @module themes/conversion.types
 */

export interface ThemeFontConversion {
  /** Original path → new path, for each file converted. */
  converted: Record<string, string>;
  /** Problems that stopped the conversion; when non-empty nothing was changed. */
  errors: string[];
}

export interface ThemeImageConversion {
  /** Original path → new path, for each file renamed. */
  converted: Record<string, string>;
  /** Lossless WebP files re-encoded under their own name. */
  reencoded: string[];
  /** Animated images left as they are. */
  skippedAnimated: string[];
  /** Problems that stopped the conversion; when non-empty nothing was changed. */
  errors: string[];
}
