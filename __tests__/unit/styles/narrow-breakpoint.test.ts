/**
 * The narrow layout's one breakpoint (workspace-navigation spec §5.5).
 *
 * `NARROW_MAX_WIDTH` (lib/layout/breakpoints.ts) is what code asks through
 * `injectNarrowLayout()`; `_narrow.css` is where all the narrow CSS lives. They
 * must agree, or the drawer would be drawn while the code thinks the window is
 * wide (or the other way round). Every width a media or container query in
 * `_narrow.css` names must be the constant (a `max-width`) or one more than it
 * (a `min-width`), and the file must be imported last so it wins its ties.
 */

import fs from 'fs'
import path from 'path'
import { NARROW_MAX_WIDTH } from '@/lib/layout/breakpoints'
import { stripCssComments } from '../../helpers/source-tree'

const ROOT = path.resolve(__dirname, '../../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

const NARROW_CSS = 'web/src/styles/qt-components/_narrow.css'

/** Every `(max-width: Npx)` / `(min-width: Npx)` inside an @media or @container prelude. */
function queryWidths(css: string): Array<{ at: string; bound: 'max' | 'min'; px: number }> {
  const out: Array<{ at: string; bound: 'max' | 'min'; px: number }> = []
  const withoutComments = stripCssComments(css)
  for (const prelude of withoutComments.matchAll(/@(media|container)\b([^{]*)\{/g)) {
    for (const m of prelude[2].matchAll(/\((max|min)-width:\s*([\d.]+)(px|rem|em)?\s*\)/g)) {
      const unit = m[3] ?? 'px'
      if (unit !== 'px') throw new Error(`${NARROW_CSS}: a query width in ${unit}; write pixels so it can be held to NARROW_MAX_WIDTH`)
      out.push({ at: prelude[1], bound: m[1] as 'max' | 'min', px: Number(m[2]) })
    }
  }
  return out
}

describe('the narrow breakpoint', () => {
  it('is 639 pixels', () => {
    expect(NARROW_MAX_WIDTH).toBe(639)
  })

  it('is the only width _narrow.css queries', () => {
    const widths = queryWidths(read(NARROW_CSS))
    expect(widths.length).toBeGreaterThan(0)
    for (const w of widths) {
      expect({ ...w, px: w.px }).toEqual({ ...w, px: w.bound === 'max' ? NARROW_MAX_WIDTH : NARROW_MAX_WIDTH + 1 })
    }
  })

  it('catches a width that drifts', () => {
    expect(queryWidths('@media (max-width: 640px) { .x { color: red } }')).toEqual([{ at: 'media', bound: 'max', px: 640 }])
    expect(queryWidths('@container qt-salon (max-width: 639px) { .x { color: red } }')).toEqual([
      { at: 'container', bound: 'max', px: 639 },
    ])
  })

  it('keys the Salon\'s insides on the chat\'s own width: one named container, queried by name', () => {
    const css = stripCssComments(read(NARROW_CSS))
    expect(css).toMatch(/\.qt-chat-layout\s*\{[^}]*container:\s*qt-salon\s*\/\s*inline-size/)
    const containerPreludes = [...css.matchAll(/@container\b([^{]*)\{/g)].map((m) => m[1].trim())
    expect(containerPreludes.length).toBeGreaterThan(0)
    for (const prelude of containerPreludes) expect(prelude).toMatch(/^qt-salon\s/)
  })

  it('is the width the chat sidebar turns into an overlay at (no private constant)', () => {
    const sidebar = read('web/src/app/surfaces/salon-room/chat-sidebar.ts')
    expect(sidebar).toContain('NARROW_MAX_WIDTH')
    expect(sidebar).not.toMatch(/=\s*6[34]\d\b/)
  })

  it('is imported last', () => {
    const imports = [...read('web/src/styles/qt-components/_index.css').matchAll(/@import\s+"([^"]+)"/g)].map((m) => m[1])
    expect(imports[imports.length - 1]).toBe('./_narrow.css')
  })

  it('is the width the rail\'s flyout turns into a sheet at (no private constant)', () => {
    const flyout = read('web/src/app/workspace/nav-flyout.ts')
    expect(flyout).toContain('injectNarrowLayout')
    expect(flyout).not.toMatch(/max-width:\s*\$\{|SHEET_MAX_WIDTH|\b639\b/)
  })
})
