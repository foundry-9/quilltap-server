/**
 * @jest-environment node
 *
 * The theme editor lays out by the width of its pane, not of the window
 * (Calliope Live, Spec I decision 4): a split pane in a wide window must not
 * get the wide layout. So no viewport breakpoint (`sm:`, `md:`, `lg:`, `xl:`,
 * `2xl:`, or their `max-` forms) may appear in `components/theme-editor/`;
 * container variants (`@lg:` and the like) are the way.
 */

import { readSourceFiles } from '../../../helpers/source-tree'

const VIEWPORT_VARIANT = /(?<![@\w-])(?:max-)?(?:sm|md|lg|xl|2xl):[a-z-[]/g

describe('theme editor layout', () => {
  it('uses no viewport breakpoint', () => {
    const offenders: string[] = []
    const files = readSourceFiles({
      roots: ['components/theme-editor'],
      extensions: ['.ts', '.tsx', '.css'],
      includeTests: true,
    })
    for (const { rel, text } of files) {
      for (const match of text.matchAll(VIEWPORT_VARIANT)) {
        offenders.push(`${rel}: ${match[0]}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('would catch one', () => {
    expect('grid md:grid-cols-2'.match(VIEWPORT_VARIANT)).not.toBeNull()
    expect('grid @md:grid-cols-2 @3xl:hidden'.match(VIEWPORT_VARIANT)).toBeNull()
  })
})
