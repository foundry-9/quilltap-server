/**
 * Enabled text is never dimmed with a fixed opacity (#981).
 *
 * `opacity-60` or `opacity-70` on text takes its contrast below what the theme
 * author chose, and the theme contrast check, which compares token pairs,
 * cannot see it. Quieter text takes `qt-text-secondary`; a state is told by
 * italics, a badge or a label.
 *
 * The files below may use one, because WCAG 1.4.3 does not apply to what they
 * dim: an icon, a picture, a disabled control, or rows about to be replaced.
 * A variant (`hover:`, `disabled:`, `group-hover:`) is not counted.
 */

import { compareWithBaseline, readSourceFiles, stripComments } from '../../helpers/source-tree'

const FIXED_OPACITY = /(?<![\w:-])opacity-(?:60|70)(?![\w-])/g

const APP = 'web/src/app/surfaces'

/** Uses that dim no enabled text, by file: how many, and what they dim. */
const ALLOWED: Record<string, { count: number; dims: string }> = {
  [`${APP}/character-new/wizard/fields-step.ts`]: { count: 1, dims: 'a disabled choice' },
  [`${APP}/character/conversations-tab.ts`]: { count: 1, dims: 'the last search, while the next one loads' },
  [`${APP}/character/subprompts/subprompt-picker.ts`]: { count: 1, dims: 'a disabled choice' },
  [`${APP}/prospero/cards/characters-card.ts`]: { count: 1, dims: 'an icon-only button' },
  [`${APP}/salon-keeping/memory-list.ts`]: { count: 1, dims: 'the last page, while the next one loads' },
  [`${APP}/salon-room/speaking-as-avatar.ts`]: { count: 1, dims: 'a portrait' },
  [`${APP}/settings-cards/chat/timestamp-config-card.ts`]: { count: 1, dims: 'a disabled card' },
  [`${APP}/settings/appearance/status-message.ts`]: { count: 1, dims: 'an icon-only button' },
  [`${APP}/terminal/terminal-embed-controls.ts`]: { count: 1, dims: 'an icon-only button' },
  [`${APP}/terminal/terminal-pane.ts`]: { count: 1, dims: 'an icon-only button' },
  [`${APP}/wardrobe/slot-ui.ts`]: { count: 1, dims: 'a locked row' },
}

const uses = (text: string): number => stripComments(text).match(FIXED_OPACITY)?.length ?? 0

describe('fixed opacity on text', () => {
  it('appears only where it dims no enabled text', () => {
    const files = readSourceFiles({ roots: ['web/src/app'] })
    expect(files.length).toBeGreaterThan(100)
    const found = Object.fromEntries(files.map(({ rel, text }) => [rel, uses(text)]))
    const allowed = Object.fromEntries(Object.entries(ALLOWED).map(([rel, { count }]) => [rel, count]))
    // Added or grown: use qt-text-secondary, italics or a label instead.
    // Shrunk or gone: take the entry off the list.
    expect(compareWithBaseline(found, allowed)).toEqual({ added: [], grown: [], shrunk: [], gone: [] })
  })

  it.each([
    ['a class list', '`<span class="text-sm opacity-70">Loading…</span>`'],
    ['a class binding', '`<li [class.opacity-60]="!cue.chosen">`'],
    ['a class expression', "`<div [class]=\"enabled ? '' : 'opacity-60'\">`"],
  ])('would catch %s', (_name, planted) => {
    expect(uses(planted)).toBe(1)
  })

  it('leaves variants and comments alone', () => {
    expect(uses('`<button class="disabled:opacity-60 hover:opacity-70 group-hover:opacity-60">`')).toBe(0)
    expect(uses('// once opacity-60\nconst quiet = 1')).toBe(0)
  })
})
