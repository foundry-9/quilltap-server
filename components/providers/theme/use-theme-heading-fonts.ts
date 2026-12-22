'use client'

/**
 * useThemeHeadingFonts
 *
 * Loads each listed theme's heading font (when it is a bundle font) so a
 * theme picker can set the theme's name in its own face. One shared style
 * element; the faces are only declared, so the browser fetches a font only
 * when a name is actually drawn in it.
 *
 * @module providers/theme/use-theme-heading-fonts
 */

import { useEffect, useMemo } from 'react'
import type { ThemeSummary } from './types'
// The rules and the style element's id live in `lib/ui/theme/heading-fonts.ts`,
// which the Angular app shares (5.0 port).
import { HEADING_FONTS_STYLE_ID as STYLE_ID, headingFontFacesCss } from '@/lib/ui/theme/heading-fonts'

export { headingFontFacesCss }

/** Inject the heading fonts of `themes` while the caller is mounted. */
export function useThemeHeadingFonts(themes: readonly (ThemeSummary | null | undefined)[]): void {
  const css = useMemo(() => headingFontFacesCss(themes), [themes])

  useEffect(() => {
    if (!css) return
    let styleEl = document.getElementById(STYLE_ID) as HTMLStyleElement | null
    if (!styleEl) {
      styleEl = document.createElement('style')
      styleEl.id = STYLE_ID
      document.head.appendChild(styleEl)
    }
    styleEl.textContent = css
    return () => {
      document.getElementById(STYLE_ID)?.remove()
    }
  }, [css])
}
