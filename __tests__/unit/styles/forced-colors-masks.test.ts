/**
 * Forced colors (Windows contrast themes) and masked glyphs (#985, #1044).
 *
 * A one-colour glyph is a background colour seen through a mask. Forced colors
 * replaces every background colour with the page's, so each class that draws
 * this way has to opt out, or the glyph vanishes.
 */

import fs from 'fs'
import path from 'path'
import { stripCssComments } from '../../helpers/source-tree'

const STYLES = path.resolve(__dirname, '../../../web/src/styles/qt-components')

/** The insides of every `@media (forced-colors: active)` block of a stylesheet. */
function forcedColorBlocks(file: string): string {
  const css = stripCssComments(fs.readFileSync(path.join(STYLES, file), 'utf8'))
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
  /** The last value a selector gives a property in forced colors: the one that wins. */
  function forcedValue(file: string, selector: string, property: string): string | undefined {
    const rules = [...forcedColorBlocks(file).matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    const rule = rules.find(([, selectors]) => selectors.split(',').some((one) => one.trim() === selector))
    const declarations = (rule?.[2] ?? '').split(';').map((one) => {
      const [name, ...value] = one.split(':')
      return { name: name.trim(), value: value.join(':').trim() }
    })
    return declarations.findLast(({ name }) => name === property)?.value
  }

  it.each([
    ['a masked glyph', '_content.css', '.qt-glyph-mask'],
    ['a built-in icon', '_icons.css', '[data-icon]'],
  ])('fills %s with the forced text color, not the theme\'s own', (_what, file, selector) => {
    expect(forcedValue(file, selector, 'forced-color-adjust')).toBe('preserve-parent-color')
  })

  // preserve-parent-color only reaches an inherited color, and many icons carry
  // a color class of their own from a later layer (#1044).
  it('makes a built-in icon with its own color class take the forced color too', () => {
    expect(forcedValue('_icons.css', '[data-icon]', 'color')).toBe('inherit !important')
  })
})
