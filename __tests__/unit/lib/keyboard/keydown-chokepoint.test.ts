/**
 * The chord door (docs/developer/features/complete/refactor-4-17-workspace-navigation.md
 * §5.4; "The chord door" in docs/developer/rules/frontend.md).
 *
 * A shortcut is answered through `shortcut()` (`web/src/app/workspace/shortcut.ts`)
 * or `matchShortcut` (`lib/keyboard/`). A file outside `lib/keyboard/` that adds its own
 * key listener must be on this allowlist of widget-local keys (arrows
 * in an open menu, picker or lightbox; Escape on a popover), which may only
 * shrink: a listed file with no listener fails as stale.
 *
 * The same test holds `isMacPlatform(` to `lib/keyboard/` and
 * `lib/utils/platform.ts`; code that shows a key formats it with `formatChord`.
 */

import { readSourceFiles, stripComments, type SourceFile } from '../../../helpers/source-tree'

const ROOTS = ['lib', 'server', 'web/src']

/** A key event's name as a string, whoever is handed it: `addEventListener`, a helper `on(document, 'keydown', …)`, a list of event names. */
const KEY_EVENT = /['"`](?:(?:window|document|body):)?key(?:down|up|press)(?:\.[\w.]+)?['"`]/
/** Mentions that attach nothing: taking a listener off, making an event, asking or stating an event's type. */
const NOT_A_LISTENER = /\bremoveEventListener\(\s*['"`]\w+['"`]|\bnew KeyboardEvent\(\s*['"`]\w+['"`]|\btype\s*(?:[!=]==?|:)\s*['"`]\w+['"`]/g
/** `(document:keydown…)` in a template or a `host` object, and `.onkeydown = …`. */
const BOUND_LISTENER = /\((?:document|window|body):key(?:down|up|press)\b|\.onkey(?:down|up|press)\s*=(?!=)/

/** Whether a file's code (comments aside) listens for a key itself. A control's own `(keydown)="…"` is not it. */
const listensForKeys = (code: string): boolean => BOUND_LISTENER.test(code) || KEY_EVENT.test(code.replace(NOT_A_LISTENER, ''))

const IS_MAC_CALL = /\bisMacPlatform\(/

/** Widget-local keys: each file's own open widget, not a shortcut. Only shrinks. */
const WIDGET_LOCAL: readonly string[] = [
  // Any key counts as the person being there; none means anything.
  'web/src/app/startup/auto-lock.service.ts',
  'web/src/app/surfaces/document/diagrams/diagram-lightbox.ts',
  'web/src/app/surfaces/library/image-navigation.ts',
  'web/src/app/surfaces/salon-room/chat-sidebar.ts',
  // While a card is carried: Escape drops it back, and the arrows move one picked up by keyboard.
  'web/src/app/surfaces/salon-staff/card-sorter.ts',
  'web/src/app/surfaces/salon/auto-scroll.ts',
  // While a row is dragged: Escape drops it back, and the arrows move one picked up by keyboard.
  'web/src/app/surfaces/settings-providers/cards/sortable-list.ts',
  'web/src/app/surfaces/theme-specimens/inspect/inspect.service.ts',
  'web/src/app/ui/click-outside.ts',
  'web/src/app/ui/console-model-picker.ts',
  'web/src/app/ui/delete-confirm-popover.ts',
  'web/src/app/ui/floating-dialog.ts',
  // A key in the list itself stops it following the newest line.
  'web/src/app/ui/keep-newest-in-view.ts',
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
    expect(listensForKeys("document.addEventListener('keydown', onKey)")).toBe(true)
    expect(listensForKeys('window.addEventListener(\n  "keydown", h)')).toBe(true)
    expect(listensForKeys("host: { '(document:keydown.escape)': 'close()' }")).toBe(true)
    expect(listensForKeys('<input (keydown)="onKey($event)" />')).toBe(false)
    expect(listensForKeys("el.addEventListener('keyup', onKey)")).toBe(true)
    expect(listensForKeys("on(document, 'keydown', (event) => go(event))")).toBe(true)
    expect(listensForKeys("this.renderer.listen('document', 'keydown.control.k', go)")).toBe(true)
    expect(listensForKeys("fromEvent(window, 'keydown').subscribe(go)")).toBe(true)
    expect(listensForKeys("for (const name of ['wheel', 'keydown']) el.addEventListener(name, stop)")).toBe(true)
    expect(listensForKeys('document.onkeydown = go')).toBe(true)
    expect(listensForKeys("document.removeEventListener('keydown', onKey)")).toBe(false)
    expect(listensForKeys("el.dispatchEvent(new KeyboardEvent('keydown', { key }))")).toBe(false)
    expect(listensForKeys("if (event.type !== 'keydown') return")).toBe(false)
    expect(IS_MAC_CALL.test('const mac = isMacPlatform()')).toBe(true)
  })

  it('adds a key listener outside lib/keyboard/ only in a widget-local file', () => {
    const listeners = files
      .filter((f) => !inKeyboardDoor(f.rel) && listensForKeys(stripComments(f.text)))
      .map((f) => f.rel)
    expect(listeners.filter((rel) => !WIDGET_LOCAL.includes(rel))).toEqual([])
  })

  it('has no stale allowlist entry', () => {
    const byRel = new Map(files.map((f) => [f.rel, f]))
    const stale = WIDGET_LOCAL.filter((rel) => {
      const file = byRel.get(rel)
      return !file || !listensForKeys(stripComments(file.text))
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
