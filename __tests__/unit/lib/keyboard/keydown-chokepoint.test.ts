/**
 * @jest-environment node
 *
 * The chord door (docs/developer/features/refactor-4-17-workspace-navigation.md
 * §5.4; "The chord door" in docs/developer/rules/frontend.md).
 *
 * A shortcut is answered through `useShortcut` / `matchShortcut`
 * (`lib/keyboard/`). A file outside `lib/keyboard/` that adds its own
 * `keydown` listener must be on this allowlist of widget-local keys (arrows
 * in an open menu, picker or lightbox; Escape on a popover), which may only
 * shrink: a listed file with no listener fails as stale.
 *
 * The same test holds `isMacPlatform(` to `lib/keyboard/` and
 * `lib/utils/platform.ts`; code that shows a key formats it with `formatChord`.
 */

import { readSourceFiles, stripComments, type SourceFile } from '../../../helpers/source-tree'

const ROOTS = ['lib', 'app', 'components', 'hooks']

const KEYDOWN_LISTENER = /\baddEventListener\(\s*['"]keydown['"]/
const IS_MAC_CALL = /\bisMacPlatform\(/

/** Widget-local keys: each file's own open widget, not a shortcut. Only shrinks. */
const WIDGET_LOCAL: readonly string[] = [
  'components/brahma-console/ModelPicker.tsx',
  'components/chat/ChatSidebar.tsx',
  'components/chat/ImageModal.tsx',
  'components/chat/diagrams/DiagramLightbox.tsx',
  'components/files/FilePreview/FilePreviewActions.tsx',
  'components/layout/left-sidebar/nav-flyout.tsx',
  'components/theme-inspect/InspectProvider.tsx',
  'components/ui/DeleteConfirmPopover.tsx',
  'components/ui/FloatingDialog.tsx',
  'components/ui/SlideOverPanel.tsx',
  'components/ui/Tooltip.tsx',
  'hooks/useClickOutside.ts',
  'hooks/useImageNavigation.ts',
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
    expect(files.map((f) => f.rel)).toContain('lib/keyboard/use-shortcut.ts')
  })

  it('catches what it should', () => {
    expect(KEYDOWN_LISTENER.test("document.addEventListener('keydown', onKey)")).toBe(true)
    expect(KEYDOWN_LISTENER.test('window.addEventListener(\n  "keydown", h)')).toBe(true)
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
