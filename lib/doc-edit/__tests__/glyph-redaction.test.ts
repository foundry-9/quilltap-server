/**
 * `hideGlyphSvg` / `restoreHiddenGlyphSvg`: an item file's glyph SVG as a
 * model may read it, line for line, and a whole-file write that brings the
 * placeholder back.
 */

import { HIDDEN_GLYPH_SVG, hideGlyphSvg, restoreHiddenGlyphSvg } from '../glyph-redaction'

const ATLAS_ONE_LINE = ['---', 'id: x', 'name: Lantern', 'svg: \'<svg viewBox="0 0 1 1"><rect/></svg>\'', 'emoji: 🏮', '---', '', 'Body.'].join('\n')
const INVENTORY = JSON.stringify({ id: 'x', name: 'Lantern', emoji: '🏮', svg: '<svg><path d="M0 0" fill="#f00"/></svg>' }, null, 2)

describe('hideGlyphSvg', () => {
  it('hides an Atlas entry SVG and keeps the line count', () => {
    const shown = hideGlyphSvg('Atlas/Things/Lantern.md', ATLAS_ONE_LINE)
    expect(shown).not.toContain('<svg')
    expect(shown).toContain(`svg: "${HIDDEN_GLYPH_SVG}"`)
    expect(shown).toContain('emoji: 🏮')
    expect(shown.split('\n')).toHaveLength(ATLAS_ONE_LINE.split('\n').length)
  })

  it('blanks the continuation lines of a block scalar', () => {
    const block = ['---', 'svg: >-', '  <svg>', '  </svg>', 'name: Lantern', '---', 'Body'].join('\n')
    expect(hideGlyphSvg('Atlas/Lantern.md', block)).toBe(['---', `svg: "${HIDDEN_GLYPH_SVG}"`, '', '', 'name: Lantern', '---', 'Body'].join('\n'))
  })

  it('leaves an entry with no SVG, and a null one, as it is', () => {
    const none = ['---', 'name: Lantern', 'svg: null', '---', 'svg: <svg> in the body is prose'].join('\n')
    expect(hideGlyphSvg('Atlas/Lantern.md', none)).toBe(none)
  })

  it('hides an Inventory object SVG', () => {
    const shown = hideGlyphSvg('Inventory/Lantern.json', INVENTORY)
    expect(JSON.parse(shown)).toMatchObject({ svg: HIDDEN_GLYPH_SVG, emoji: '🏮', name: 'Lantern' })
  })

  it('leaves any other file alone', () => {
    expect(hideGlyphSvg('Notes/Lantern.md', ATLAS_ONE_LINE)).toBe(ATLAS_ONE_LINE)
    expect(hideGlyphSvg('notes.json', INVENTORY)).toBe(INVENTORY)
  })
})

describe('restoreHiddenGlyphSvg', () => {
  it('puts the original SVG back into a rewritten Atlas entry and Inventory object', () => {
    const atlas = hideGlyphSvg('Atlas/Lantern.md', ATLAS_ONE_LINE).replace('Body.', 'New body.')
    expect(restoreHiddenGlyphSvg('Atlas/Lantern.md', atlas, ATLAS_ONE_LINE)).toBe(ATLAS_ONE_LINE.replace('Body.', 'New body.'))
    const inv = hideGlyphSvg('Inventory/Lantern.json', INVENTORY).replace('"Lantern"', '"Brass Lantern"')
    expect(JSON.parse(restoreHiddenGlyphSvg('Inventory/Lantern.json', inv, INVENTORY)).svg).toBe('<svg><path d="M0 0" fill="#f00"/></svg>')
  })

  it('changes nothing without the placeholder or a previous file', () => {
    expect(restoreHiddenGlyphSvg('Atlas/Lantern.md', ATLAS_ONE_LINE, null)).toBe(ATLAS_ONE_LINE)
    expect(restoreHiddenGlyphSvg('Atlas/Lantern.md', 'plain', ATLAS_ONE_LINE)).toBe('plain')
  })
})
