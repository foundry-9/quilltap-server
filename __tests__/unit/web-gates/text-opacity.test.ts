/**
 * Enabled text is never dimmed with a fixed opacity (#981, #1042).
 *
 * `opacity-40` or `opacity-80` on text takes its contrast below what the theme
 * author chose, and the theme contrast check, which compares token pairs,
 * cannot see it. Every value counts but 0 (hidden) and 100 (not dimmed).
 * Quieter text takes `qt-text-secondary`; a state is told by italics, a badge,
 * a border or a label.
 *
 * The files below may use one, because WCAG 1.4.3 does not apply to what they
 * dim: an icon, a picture, a disabled control, or rows about to be replaced.
 * The two picture captions are light text on a dark overlay.
 * A variant (`hover:`, `disabled:`, `group-hover:`) is not counted.
 */

import { compareWithBaseline, readSourceFiles, stripComments } from '../../helpers/source-tree'

const FIXED_OPACITY = /(?<![\w:-])opacity-(?!(?:0|100)(?![\w.-]))[\d[]/g

const APP = 'web/src/app/surfaces'
const UI = 'web/src/app/ui'

/** Uses that dim no enabled text below 4.5:1, by file: how many, and what they dim. */
const ALLOWED: Record<string, { count: number; dims: string }> = {
  [`${APP}/brahma/message-list.ts`]: { count: 1, dims: 'an icon-only button' },
  [`${APP}/character-new/wizard/fields-step.ts`]: { count: 1, dims: 'a disabled choice' },
  [`${APP}/character/character-header.ts`]: { count: 1, dims: 'a separator, hidden from screen readers' },
  [`${APP}/character/conversations-tab.ts`]: { count: 1, dims: 'the last search, while the next one loads' },
  [`${APP}/character/subprompts/subprompt-picker.ts`]: { count: 1, dims: 'a disabled choice' },
  [`${APP}/generate-image/generation-attempt-log.ts`]: { count: 1, dims: 'an icon' },
  [`${APP}/inventory/inventory-reference-picker.ts`]: { count: 1, dims: 'a disabled row' },
  [`${APP}/item-browser/item-picture-frame.ts`]: { count: 1, dims: 'a caption, light text on the dark overlay of a picture' },
  [`${APP}/library/library-listing.ts`]: { count: 1, dims: 'the upload button, disabled while it uploads' },
  [`${APP}/prospero/cards/characters-card.ts`]: { count: 1, dims: 'an icon-only button' },
  [`${APP}/salon-keeping/gallery-picture.ts`]: { count: 1, dims: 'a caption, light text on the dark overlay of a picture' },
  [`${APP}/salon-keeping/memory-list.ts`]: { count: 1, dims: 'the last page, while the next one loads' },
  [`${APP}/salon-room/speaker-selector.ts`]: { count: 1, dims: 'a disabled button' },
  [`${APP}/salon-room/speaking-as-avatar.ts`]: { count: 1, dims: 'a portrait' },
  [`${APP}/salon-tools/run-tool-dialog.ts`]: { count: 1, dims: 'a disabled choice' },
  [`${APP}/salon-tools/tool-toggle.ts`]: { count: 3, dims: 'disabled checkboxes and their labels' },
  [`${APP}/scriptorium/deconvert-store-dialog.ts`]: { count: 1, dims: 'a disabled button' },
  [`${APP}/scriptorium/store-card.ts`]: { count: 5, dims: 'disabled buttons' },
  [`${APP}/scriptorium/store-detail.ts`]: { count: 1, dims: 'a disabled button' },
  [`${APP}/settings-cards/chat/context-compression-card.ts`]: { count: 2, dims: 'disabled settings, and a disabled switch' },
  [`${APP}/settings-cards/chat/llm-logging-card.ts`]: { count: 1, dims: 'a disabled setting' },
  [`${APP}/settings-cards/chat/timestamp-config-card.ts`]: { count: 2, dims: 'a disabled card, and its disabled choices' },
  [`${APP}/settings-cards/shared/boxed-toggle.ts`]: { count: 1, dims: 'a disabled setting' },
  [`${APP}/settings/appearance/color-mode-selector.ts`]: { count: 1, dims: 'disabled buttons' },
  [`${APP}/settings/appearance/status-message.ts`]: { count: 1, dims: 'an icon-only button' },
  [`${APP}/settings/appearance/theme-card.ts`]: { count: 1, dims: 'a disabled card' },
  [`${APP}/settings/appearance/theme-icon-sheet.ts`]: { count: 1, dims: 'an icon' },
  [`${APP}/terminal/terminal-embed-controls.ts`]: { count: 1, dims: 'an icon-only button' },
  [`${APP}/terminal/terminal-pane.ts`]: { count: 1, dims: 'an icon-only button' },
  [`${APP}/wardrobe/image-prompt-optimizer-modal.ts`]: { count: 2, dims: 'the two strokes of a spinner' },
  [`${APP}/wardrobe/import-from-image-modal.ts`]: { count: 2, dims: 'the two strokes of a spinner' },
  [`${APP}/wardrobe/slot-ui.ts`]: { count: 1, dims: 'a locked row' },
  [`${UI}/provider-options-panel.ts`]: { count: 1, dims: 'a disabled choice' },
  [`${UI}/spinner.ts`]: { count: 2, dims: 'the two strokes of the spinner' },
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
    ['a card dimmed for its state', '`<div class="qt-card" [class.opacity-75]="archived()">`'],
    ['a line in a warning box', '`<p class="mt-1 opacity-80">`'],
    ['a choice not taken', "`${badge} ${selected ? '' : 'opacity-40'}`"],
    ['an unticked row', '`<div class="border" [class.opacity-50]="!item.selected">`'],
    ['a value of its own', '`<p class="opacity-[0.72]">`'],
  ])('would catch %s', (_name, planted) => {
    expect(uses(planted)).toBe(1)
  })

  it('leaves alone text that is hidden or not dimmed', () => {
    expect(uses("`<img [class]=\"shown() ? 'opacity-100' : 'opacity-0'\">`")).toBe(0)
    expect(uses('`<div class="opacity-0 transition-opacity">`')).toBe(0)
  })

  it('leaves variants and comments alone', () => {
    expect(uses('`<button class="disabled:opacity-60 hover:opacity-70 group-hover:opacity-60">`')).toBe(0)
    expect(uses('// once opacity-60\nconst quiet = 1')).toBe(0)
  })
})
