/**
 * Forced colors (Windows contrast themes) and masked glyphs (#985).
 *
 * A one-colour glyph is a background colour seen through a mask. Forced colors
 * replaces every background colour with the page's, so each class that draws
 * this way has to opt out, or the glyph vanishes.
 */

import fs from 'fs'
import path from 'path'

const STYLES = path.resolve(__dirname, '../../../web/src/styles/qt-components')

/** The insides of every `@media (forced-colors: active)` block of a stylesheet. */
function forcedColorBlocks(file: string): string {
  const css = fs.readFileSync(path.join(STYLES, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const blocks: string[] = []
  for (const match of css.matchAll(/@media\s*\(forced-colors:\s*active\)\s*\{/g)) {
    const start = match.index + match[0].length
    let depth = 1
    let at = start
    for (; depth > 0 && at < css.length; at++) {
      if (css[at] === '{') depth++
      else if (css[at] === '}') depth--
    }
    blocks.push(css.slice(start, at - 1))
  }
  return blocks.join('\n')
}

describe('masked glyphs in forced colors', () => {
  /** The last `forced-color-adjust` a selector is given in forced colors: the one that wins. */
  function adjustOf(file: string, selector: string): string | undefined {
    const rules = [...forcedColorBlocks(file).matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    const rule = rules.find(([, selectors]) => selectors.split(',').some((one) => one.trim() === selector))
    return [...(rule?.[2] ?? '').matchAll(/forced-color-adjust:\s*([\w-]+)/g)].at(-1)?.[1]
  }

  it('fills a masked glyph with the forced text color, not the theme\'s own', () => {
    expect(adjustOf('_content.css', '.qt-glyph-mask')).toBe('preserve-parent-color')
  })

  it('keeps the fill of a built-in icon', () => {
    expect(adjustOf('_icons.css', '[data-icon]')).toMatch(/^(none|preserve-parent-color)$/)
  })
})
