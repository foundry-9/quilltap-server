/**
 * Glyph fields — the two Zod field definitions every surface with a glyph
 * uses (tags, groups, projects, Atlas entries, Inventory objects), so the
 * caps have one home.
 *
 * A glyph is the small mark that stands for a thing in a row, chip, badge or
 * card: an SVG, else an emoji, else the surface's fallback. The SVG is
 * sanitised on write by `sanitizeGlyphSvg` (`lib/glyph/svg.ts`) and drawn only
 * by `<Glyph>` (`components/ui/glyph.tsx`), never inlined.
 *
 * Data layer: imports only `zod`.
 *
 * @module schemas/glyph.types
 */

import { z } from 'zod';

/** The SVG glyph cap, in bytes of the cleaned markup, for every surface. */
export const GLYPH_SVG_MAX_BYTES = 16 * 1024;

/**
 * The emoji glyph cap, in UTF-16 code units, for every surface. Long enough
 * for a flag, a skin tone or a joined family; short enough that the field is
 * a glyph and not a caption.
 */
export const GLYPH_EMOJI_MAX = 16;

/** An emoji (or any short text) glyph. */
export const GlyphEmojiSchema = z.string().max(GLYPH_EMOJI_MAX);

/** An inline SVG glyph, sanitised on write. */
export const GlyphSvgSchema = z.string().max(GLYPH_SVG_MAX_BYTES);
