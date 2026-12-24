/**
 * The shortcut registry (docs/developer/features/complete/refactor-4-17-workspace-navigation.md
 * §5.4, §7 Phase 4): ids are unique, no two entries in a scope share a chord,
 * every help slug is a page, no first chord is one a browser or a desktop keeps
 * for itself (#518), and every shortcut outside the composer is bound by
 * exactly one `shortcut(` or `matchShortcut(` call (`SHARED` aside).
 */

import fs from 'node:fs'
import path from 'node:path'
import { SHORTCUTS, boundChords, type ShortcutDef } from '@/lib/keyboard/shortcuts'
import { parseChord, resolveChord, type ResolvedChord } from '@/lib/keyboard/chords'
import { readSourceFiles, stripComments, REPO_ROOT } from '../../../helpers/source-tree'

const ALL: readonly ShortcutDef[] = SHORTCUTS

/**
 * Chords a browser, the operating system or a common desktop keeps, by
 * platform. A first chord on either list does not reach the page (#518).
 * Extended by the Phase 4 manual matrix.
 */
const RESERVED: { chord: string; mac: boolean[]; why: string }[] = [
  { chord: 'Primary+KeyT', mac: [true, false], why: 'new browser tab' },
  { chord: 'Primary+KeyN', mac: [true, false], why: 'new browser window' },
  { chord: 'Primary+KeyW', mac: [true, false], why: 'close browser tab' },
  { chord: 'Primary+Shift+KeyT', mac: [true, false], why: 'reopen closed browser tab' },
  { chord: 'Primary+Shift+KeyN', mac: [true, false], why: 'private window' },
  { chord: 'Primary+Shift+KeyW', mac: [true, false], why: 'close browser window' },
  { chord: 'Ctrl+Tab', mac: [true, false], why: 'next browser tab' },
  { chord: 'Ctrl+Shift+Tab', mac: [true, false], why: 'previous browser tab' },
  { chord: 'Ctrl+PageUp', mac: [true, false], why: 'previous browser tab' },
  { chord: 'Ctrl+PageDown', mac: [true, false], why: 'next browser tab' },
  { chord: 'Primary+Alt+ArrowLeft', mac: [true], why: 'Cmd+Option+Left: previous browser tab on a Mac' },
  { chord: 'Primary+Alt+ArrowRight', mac: [true], why: 'Cmd+Option+Right: next browser tab on a Mac' },
  { chord: 'Ctrl+Alt+ArrowLeft', mac: [false], why: 'switch desktop on common Linux desktops' },
  { chord: 'Ctrl+Alt+ArrowRight', mac: [false], why: 'switch desktop on common Linux desktops' },
  { chord: 'Ctrl+Alt+ArrowUp', mac: [false], why: 'switch desktop on common Linux desktops' },
  { chord: 'Ctrl+Alt+ArrowDown', mac: [false], why: 'switch desktop on common Linux desktops' },
  { chord: 'Ctrl+Alt+KeyT', mac: [false], why: 'open a terminal on common Linux desktops' },
  { chord: 'Primary+Backquote', mac: [true], why: 'Cmd+`: cycle windows on macOS' },
]

function same(a: ResolvedChord, b: ResolvedChord): boolean {
  if (a.key !== b.key || a.ctrl !== b.ctrl || a.meta !== b.meta || a.alt !== b.alt) return false
  return a.shift === null || b.shift === null || a.shift === b.shift
}

describe('the shortcut registry', () => {
  it('has unique ids', () => {
    const ids = ALL.map((s) => s.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('parses every chord', () => {
    for (const def of ALL) {
      for (const chord of boundChords(def)) expect(() => parseChord(chord)).not.toThrow()
    }
  })

  it('gives no two entries in one scope the same chord, on either platform', () => {
    const clashes: string[] = []
    for (const mac of [true, false]) {
      for (let i = 0; i < ALL.length; i++) {
        for (let j = i + 1; j < ALL.length; j++) {
          const a = ALL[i]
          const b = ALL[j]
          if (a.scope !== b.scope) continue
          for (const ca of boundChords(a)) {
            for (const cb of boundChords(b)) {
              if (same(resolveChord(ca, mac), resolveChord(cb, mac))) clashes.push(`${a.id} ${ca} / ${b.id} ${cb} (mac: ${mac})`)
            }
          }
        }
      }
    }
    expect(clashes).toEqual([])
  })

  it('points every entry at a help page that exists', () => {
    for (const def of ALL) {
      expect(fs.existsSync(path.join(REPO_ROOT, 'help', `${def.help}.md`))).toBe(true)
    }
  })

  it('shows no chord a browser or desktop keeps for itself (#518)', () => {
    const hits: string[] = []
    for (const def of ALL) {
      for (const reserved of RESERVED) {
        for (const mac of reserved.mac) {
          if (same(resolveChord(def.chords[0], mac), resolveChord(reserved.chord, mac))) {
            hits.push(`${def.id}: ${def.chords[0]} is ${reserved.chord} (${reserved.why})`)
          }
        }
      }
    }
    expect(hits).toEqual([])
  })

  it('keeps the replaced chords bound for the desktop app', () => {
    const byId = new Map(ALL.map((s) => [s.id, s]))
    expect(byId.get('salon.toggle-terminal')?.desktopOnlyChords).toEqual(['Primary+Shift+KeyT'])
    expect(byId.get('workspace.next-tab')?.desktopOnlyChords).toEqual(['Primary+Alt+ArrowRight'])
    expect(byId.get('workspace.prev-tab')?.desktopOnlyChords).toEqual(['Primary+Alt+ArrowLeft'])
  })

  describe('bindings', () => {
    /** Shortcuts two owners answer, each for its own pane; whichever is not focused passes the key on. */
    const SHARED: Record<string, readonly string[]> = {
      'salon.exit-focus': ['web/src/app/surfaces/document/salon-documents.ts', 'web/src/app/surfaces/salon/view.ts'],
    }
    const USE = /\bshortcut\(\s*'([^']+)'/g
    const MATCH = /\bmatchShortcut\(\s*[\w.]+\s*,\s*'([^']+)'/g
    let calls: Map<string, string[]>

    beforeAll(() => {
      calls = new Map()
      const files = readSourceFiles({ roots: ['server', 'web/src', 'lib'], exclude: ['lib/keyboard'] })
      for (const file of files) {
        const text = stripComments(file.text)
        for (const re of [USE, MATCH]) {
          for (const m of text.matchAll(re)) calls.set(m[1], [...(calls.get(m[1]) ?? []), file.rel])
        }
      }
    })

    it('catches both forms', () => {
      expect([..."shortcut('a.b', () => {})".matchAll(USE)].map((m) => m[1])).toEqual(['a.b'])
      expect([..."matchShortcut(event, 'a.b')".matchAll(MATCH)].map((m) => m[1])).toEqual(['a.b'])
    })

    it('binds every shortcut outside the composer exactly once', () => {
      const wrong: string[] = []
      for (const def of ALL) {
        if (def.scope === 'composer') continue
        const sites = calls.get(def.id) ?? []
        if (def.id in SHARED) expect([...sites].sort()).toEqual(SHARED[def.id])
        else if (sites.length !== 1) wrong.push(`${def.id}: ${sites.length} sites ${sites.join(', ')}`)
      }
      expect(wrong).toEqual([])
    })

    it('binds no id the registry lacks', () => {
      const known = new Set(ALL.map((s) => s.id))
      expect([...calls.keys()].filter((id) => !known.has(id))).toEqual([])
    })
  })
})
