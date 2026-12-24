/**
 * The chord door (docs/developer/features/complete/refactor-4-17-workspace-navigation.md
 * §5.4; "The chord door" in docs/developer/rules/frontend.md).
 *
 * A shortcut is answered through `shortcut()` (`web/src/app/workspace/shortcut.ts`)
 * or `matchShortcut` (`lib/keyboard/`). A file outside `lib/keyboard/` that adds its own
 * `keydown` listener must be on this allowlist of widget-local keys (arrows
 * in an open menu, picker or lightbox; Escape on a popover), which may only
 * shrink: a listed file with no listener fails as stale.
 *
 * The same test holds `isMacPlatform(` to `lib/keyboard/` and
 * `lib/utils/platform.ts`; code that shows a key formats it with `formatChord`.
 */

import { readSourceFiles, stripComments, type SourceFile } from '../../../helpers/source-tree'

const ROOTS = ['lib', 'server', 'web/src']

/** `addEventListener('keydown', …)`, or a template's or host's `(document:keydown…)`. */
const KEYDOWN_LISTENER = /\baddEventListener\(\s*['"]keydown['"]|\((?:document|window|body):keydown\b/
const IS_MAC_CALL = /\bisMacPlatform\(/

/** Widget-local keys: each file's own open widget, not a shortcut. Only shrinks. */
const WIDGET_LOCAL: readonly string[] = [
  'web/src/app/surfaces/document/diagrams/diagram-lightbox.ts',
  'web/src/app/surfaces/library/image-navigation.ts',
  'web/src/app/surfaces/salon-room/chat-sidebar.ts',
  'web/src/app/surfaces/salon/auto-scroll.ts',
  'web/src/app/surfaces/theme-specimens/inspect/inspect.service.ts',
  'web/src/app/ui/click-outside.ts',
  'web/src/app/ui/console-model-picker.ts',
  'web/src/app/ui/delete-confirm-popover.ts',
  'web/src/app/ui/floating-dialog.ts',
  'web/src/app/ui/slide-over-panel.ts',
  'web/src/app/ui/tooltip.ts',
  'web/src/app/workspace/nav-flyout.ts',
]

function inKeyboardDoor(rel: string): boolean {
  return rel.startsWith('lib/keyboard/')
}

let files: SourceFile[]

beforeAll(() => {
  files = readSourceFiles({ roots: ROOTS })
})

describe('the chord door', () => {
  it('scans the tree', () => {
    expect(files.length).toBeGreaterThan(2000)
    expect(files.map((f) => f.rel)).toContain('lib/keyboard/shortcut-listener.ts')
  })

  it('catches what it should', () => {
    expect(KEYDOWN_LISTENER.test("document.addEventListener('keydown', onKey)")).toBe(true)
    expect(KEYDOWN_LISTENER.test('window.addEventListener(\n  "keydown", h)')).toBe(true)
    expect(KEYDOWN_LISTENER.test("host: { '(document:keydown.escape)': 'close()' }")).toBe(true)
    expect(KEYDOWN_LISTENER.test('<input (keydown)="onKey($event)" />')).toBe(false)
    expect(KEYDOWN_LISTENER.test("el.addEventListener('keyup', onKey)")).toBe(false)
    expect(IS_MAC_CALL.test('const mac = isMacPlatform()')).toBe(true)
  })

  it('adds a keydown listener outside lib/keyboard/ only in a widget-local file', () => {
    const listeners = files
      .filter((f) => !inKeyboardDoor(f.rel) && KEYDOWN_LISTENER.test(stripComments(f.text)))
      .map((f) => f.rel)
    expect(listeners.filter((rel) => !WIDGET_LOCAL.includes(rel))).toEqual([])
  })

  it('has no stale allowlist entry', () => {
    const byRel = new Map(files.map((f) => [f.rel, f]))
    const stale = WIDGET_LOCAL.filter((rel) => {
      const file = byRel.get(rel)
      return !file || !KEYDOWN_LISTENER.test(stripComments(file.text))
    })
    expect(stale).toEqual([])
  })

  it('asks isMacPlatform only in lib/keyboard/ and lib/utils/platform.ts', () => {
    const callers = files
      .filter((f) => IS_MAC_CALL.test(stripComments(f.text)))
      .map((f) => f.rel)
      .filter((rel) => !inKeyboardDoor(rel) && rel !== 'lib/utils/platform.ts')
    expect(callers).toEqual([])
  })
})
