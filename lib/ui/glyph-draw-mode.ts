/**
 * Which way a glyph is drawn: the framework-free half of `<Glyph>`
 * (`components/ui/glyph.tsx`), shared with its Angular port
 * (`web/src/app/ui/glyph.ts`).
 *
 * @module lib/ui/glyph-draw-mode
 */

import { glyphSvgForRead, glyphSvgIsMonochrome } from '@/lib/glyph/svg'

export type GlyphSize = 'sm' | 'md' | 'inherit'

/** The monochrome answer per SVG string; the same few glyphs are drawn over and over. */
const MONOCHROME_CACHE = new Map<string, boolean>()
const MONOCHROME_CACHE_LIMIT = 500

/** Whether an SVG is drawn as a mask in the text colour (memoised per string). */
export function isMaskGlyph(svg: string): boolean {
  const known = MONOCHROME_CACHE.get(svg)
  if (known !== undefined) return known
  const answer = glyphSvgIsMonochrome(svg)
  if (MONOCHROME_CACHE.size >= MONOCHROME_CACHE_LIMIT) MONOCHROME_CACHE.clear()
  MONOCHROME_CACHE.set(svg, answer)
  return answer
}

/** Which way a glyph is drawn, for the editor's note under its preview. */
export type GlyphDrawMode = 'mask' | 'image' | 'emoji' | 'fallback'

export function glyphDrawMode(svg: string | null | undefined, emoji: string | null | undefined): GlyphDrawMode {
  const usable = glyphSvgForRead(svg)
  if (usable) return isMaskGlyph(usable) ? 'mask' : 'image'
  return emoji ? 'emoji' : 'fallback'
}
