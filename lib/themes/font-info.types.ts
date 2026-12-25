/**
 * What a font file says about itself, as types only: `./font-info.ts` reads
 * it, and the browser names it without reaching the font reader.
 *
 * @module themes/font-info.types
 */

export type FontFormat = 'woff2' | 'woff' | 'ttf' | 'otf';
export type FontStyle = 'normal' | 'italic' | 'oblique';

/**
 * What the font's OS/2 `fsType` says about embedding it: installable (no
 * restriction), editable, preview-and-print, or restricted (no embedding).
 */
export type FontEmbedding = 'installable' | 'editable' | 'preview-print' | 'restricted';

export interface FontInfo {
  format: FontFormat;
  family: string;
  /** `"400"`, or a variable font's `wght` range such as `"100 900"`. */
  weight: string;
  style: FontStyle;
  variable: boolean;
  /** Variation axis tags (`wght`, `wdth`, …), empty for a static font. */
  axes: string[];
  /** The licence description from the name table (ID 13), trimmed; a hint only. */
  licence: string | null;
  /** The licence URL from the name table (ID 14). */
  licenceUrl: string | null;
  embedding: FontEmbedding;
}

export interface FontNameGuess {
  family: string;
  weight: string;
  style: FontStyle;
  variable: boolean;
}
