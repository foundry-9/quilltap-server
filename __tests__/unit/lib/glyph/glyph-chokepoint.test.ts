/**
 * One door for glyph SVGs.
 *
 * A stored glyph SVG (a tag's, a group's, a project's, an Atlas entry's, an
 * Inventory object's) is cleaned by `sanitizeGlyphSvg` and drawn by `<Glyph>`
 * through a data URI it builds with `glyphSvgDataUri` — never inlined, so a
 * file edited by hand is safe to render. A second data-URI builder, a second
 * sanitiser, or an inlined glyph would each open a way around that.
 */

import { readSourceFiles } from '../../../helpers/source-tree'

const SCAN_DIRS = ['app', 'server', 'components', 'hooks', 'lib']
const DOOR = 'lib/glyph/svg.ts'

/** Builders of an SVG data URI that are not glyphs. */
const DATA_URI_ALLOWLIST = new Set([
  // A diagram exported to PNG: its own markup, rendered off-screen.
  'components/chat/diagrams/export-png.ts',
  // The theme registry's select-arrow default, a constant.
  'lib/themes/registry/groups/input.ts',
])

/** SVG sanitisers that are not for stored glyphs. */
const SANITISER_ALLOWLIST = new Set([
  // Diagrams rendered inside a message, cleaned with the DOM in the browser.
  'components/chat/diagrams/sanitize-svg.ts',
  // The write-side door's logging wrappers over the sanitiser.
  'lib/glyph/write.ts',
])

/** The components that draw or edit a glyph: none may inline markup. */
const GLYPH_COMPONENTS = [
  'components/ui/glyph.tsx',
  'components/ui/glyph-editor.tsx',
  'components/ui/emoji-field.tsx',
  'components/inventory/inventory-glyph.tsx',
]

describe('glyph chokepoint', () => {
  it('only lib/glyph/svg.ts builds a data:image/svg+xml URI', () => {
    const offenders: string[] = []
    for (const { rel, text } of readSourceFiles({ roots: SCAN_DIRS })) {
      if (rel === DOOR || DATA_URI_ALLOWLIST.has(rel)) continue
      text.split('\n').forEach((line, i) => {
        if (line.includes('data:image/svg+xml')) offenders.push(`${rel}:${i + 1}`)
      })
    }
    expect(offenders).toEqual([])
  })

  it('sanitizeGlyphSvg is the only SVG sanitiser for stored glyphs', () => {
    const offenders: string[] = []
    const SANITISER = /export\s+(?:async\s+)?(?:function|const)\s+sanitize\w*Svg\w*/i
    for (const { rel, text } of readSourceFiles({ roots: SCAN_DIRS })) {
      if (rel === DOOR || SANITISER_ALLOWLIST.has(rel)) continue
      text.split('\n').forEach((line, i) => {
        if (SANITISER.test(line)) offenders.push(`${rel}:${i + 1}`)
      })
    }
    expect(offenders).toEqual([])
  })

  it('no glyph component inlines markup', () => {
    const files = readSourceFiles({ roots: GLYPH_COMPONENTS })
    expect(files.map((f) => f.rel).sort()).toEqual([...GLYPH_COMPONENTS].sort())
    for (const { rel, text } of files) {
      expect({ rel, inlines: /dangerouslySetInnerHTML|innerHTML\s*=/.test(text) }).toEqual({ rel, inlines: false })
    }
  })

  it('the doc tools build an announcement diff only through glyphHiddenUnifiedDiff', () => {
    // A raw generateUnifiedDiff of an item file would carry its glyph SVG into
    // a Librarian announcement a character reads.
    const offenders: string[] = []
    let doorUses = 0
    for (const { rel, text } of readSourceFiles({ roots: ['lib/tools/handlers'] })) {
      text.split('\n').forEach((line, i) => {
        if (/\bgenerateUnifiedDiff\s*\(/.test(line)) offenders.push(`${rel}:${i + 1}`)
        if (/\bglyphHiddenUnifiedDiff\s*\(/.test(line)) doorUses++
      })
    }
    expect(offenders).toEqual([])
    expect(doorUses).toBeGreaterThan(0)
  })

  it('the door still builds the URI and cleans', () => {
    const source = readSourceFiles({ roots: [DOOR] })[0].text
    expect(source).toMatch(/export function glyphSvgDataUri/)
    expect(source).toMatch(/export function sanitizeGlyphSvg/)
  })
})
