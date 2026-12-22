/**
 * The `@font-face` rules that let a theme picker set each theme's name in
 * the theme's own heading face, and the id of the one style element that
 * holds them. Shared by React's `useThemeHeadingFonts` and the Angular app's
 * (5.0 port).
 *
 * @module lib/ui/theme/heading-fonts
 */

import type { ThemeSummary } from './types'

/** The id of the shared style element. */
export const HEADING_FONTS_STYLE_ID = 'theme-preview-fonts'

function fontFormat(url: string): string {
  const pathname = url.split('?')[0].toLowerCase()
  if (pathname.endsWith('.woff2')) return 'woff2'
  if (pathname.endsWith('.ttf')) return 'truetype'
  if (pathname.endsWith('.otf')) return 'opentype'
  return 'woff'
}

/** Escape a value for a single-quoted CSS string. */
function cssQuoted(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/[\n\r]/g, ' ')}'`
}

/** The @font-face rules for the given themes' bundle heading fonts. */
export function headingFontFacesCss(themes: readonly (ThemeSummary | null | undefined)[]): string {
  const seen = new Set<string>()
  const rules: string[] = []
  for (const theme of themes) {
    const font = theme?.headingFont
    if (!font?.url || seen.has(font.family)) continue
    seen.add(font.family)
    rules.push(
      `@font-face { font-family: ${cssQuoted(font.family)}; src: url(${cssQuoted(font.url)}) format('${fontFormat(font.url)}'); font-display: swap; }`
    )
  }
  return rules.join('\n')
}
