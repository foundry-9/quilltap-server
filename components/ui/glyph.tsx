'use client'

/**
 * `<Glyph>` — the one renderer for the small mark that stands for a thing in a
 * row, chip, badge or card: a tag, a group, a project, an Atlas entry, an
 * Inventory object.
 *
 *   - `svg` present and monochrome (it paints only in `currentColor`) → a span
 *     masked by the SVG and filled with the text colour, so a line icon
 *     follows the theme and a tag's foreground colour;
 *   - `svg` present otherwise → an `<img>` of the SVG, drawn in its own colours;
 *   - else `emoji` → the text;
 *   - else `fallback` (the surface's default icon, an abbreviation, or nothing).
 *
 * The SVG is **never** inlined into the DOM, on any surface: it reaches the
 * page only as a data URI (`glyphSvgDataUri`), where nothing in it can run.
 * That is what makes a hand-edited `properties.json` or Atlas file safe to
 * draw though it bypassed the write-time sanitiser. A stored SVG over the cap
 * is treated as absent.
 *
 * The glyph is decorative (`aria-hidden`); the thing's name is always beside
 * it or in a `title`.
 *
 * @module components/ui/glyph
 */

import type { CSSProperties, ReactNode } from 'react'
import { glyphSvgDataUri, glyphSvgForRead, glyphSvgIsMonochrome } from '@/lib/glyph/svg'

export type GlyphSize = 'sm' | 'md' | 'inherit'

export interface GlyphProps {
  /** The thing's SVG glyph, if it has one. */
  svg?: string | null
  /** The thing's emoji glyph, if it has one. */
  emoji?: string | null
  /** `sm` (1.25rem), `md` (2rem), or `inherit` (one em of the surrounding text). */
  size?: GlyphSize
  /** What to draw with neither SVG nor emoji. Nothing when omitted. */
  fallback?: ReactNode
  /** Extra classes on the glyph element. */
  className?: string
  /** For tests and the surfaces that already name their glyph. */
  'data-testid'?: string
}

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

export function Glyph({ svg, emoji, size = 'sm', fallback = null, className, 'data-testid': testId }: Readonly<GlyphProps>) {
  const classes = (...extra: string[]) =>
    ['qt-glyph', `qt-glyph-${size}`, ...extra, className].filter(Boolean).join(' ')
  const usable = glyphSvgForRead(svg)

  if (usable) {
    const uri = glyphSvgDataUri(usable)
    if (isMaskGlyph(usable)) {
      // The data URI is quoted for CSS `url()`; encodeURIComponent leaves no
      // bare quote, bracket or space in it.
      const style = { '--qt-glyph-mask': `url("${uri}")` } as CSSProperties
      return (
        <span
          className={classes('qt-glyph-mask')}
          style={style}
          aria-hidden="true"
          data-glyph="mask"
          data-testid={testId}
        />
      )
    }
    return (
      <img
        src={uri}
        alt=""
        aria-hidden="true"
        className={classes()}
        data-glyph="image"
        data-testid={testId}
      />
    )
  }

  if (emoji) {
    return (
      <span className={classes()} aria-hidden="true" data-glyph="emoji" data-testid={testId}>
        {emoji}
      </span>
    )
  }

  if (fallback === null || fallback === undefined || fallback === false) return null
  return (
    <span className={classes()} aria-hidden="true" data-glyph="fallback" data-testid={testId}>
      {fallback}
    </span>
  )
}

export default Glyph
