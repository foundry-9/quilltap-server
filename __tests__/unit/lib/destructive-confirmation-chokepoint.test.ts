/**
 * One door for destructive confirmation (refactor 4.17, dialogs spec §5.2).
 *
 * A destructive ask is `showConfirmation({ body, confirmLabel, tone: 'danger' })`
 * (or a `ConfirmFn` handed down the item families), a bespoke dialog's
 * `DestructiveActions` footer, or the inline `DeleteConfirmPopover`. Its button
 * names what goes ("Delete chat"), Cancel holds focus, and red means "this
 * click deletes": the control that opens a delete is quiet.
 *
 * The rules:
 *  1. `showConfirmation(` takes a string or object literal, except where a
 *     `ConfirmFn` value is forwarded (`ItemControlDialogShell.tsx`,
 *     `WardrobeCard.tsx`).
 *  2. The plain string form (Cancel / Confirm) never asks about a delete.
 *  3. An options literal whose `confirmLabel` starts with Delete, Remove,
 *     Discard, Replace, Rebuild or Start over carries `tone: 'danger'`.
 *  4. `qt-button-destructive` appears only in `DestructiveActions.tsx`,
 *     `DeleteConfirmPopover.tsx` and the baseline below, which only shrinks.
 *  5. No toast action is labelled "Undo": deletes stay permanent (owner
 *     decision 16).
 */

import { compareWithBaseline, readSourceFiles, stripComments } from '../../helpers/source-tree'

const ROOTS = ['app', 'components', 'hooks', 'lib']

/** Files that forward a `ConfirmFn` value to `showConfirmation` rather than a literal. */
const FORWARDERS = new Set([
  'components/item-browser/ItemControlDialogShell.tsx',
  'app/prospero/[id]/components/WardrobeCard.tsx',
])

/** The three confirmation components: the only places a red button belongs. */
const RED_DOORS = new Set(['components/ui/DestructiveActions.tsx', 'components/ui/DeleteConfirmPopover.tsx'])

/**
 * Red buttons outside the doors, each with its reason. Only shrinks: an entry
 * whose count falls or that disappears fails as stale, so take it out.
 */
const RED_BASELINE: Record<string, { count: number; reason: string }> = {
  'components/character-delete-dialog.tsx': {
    count: 1,
    reason: 'Its footer moves onto DestructiveActions with the counted labels in Phase 3 (S13.P3).',
  },
  'components/settings/plugins-tab.tsx': {
    count: 2,
    reason: 'Uninstall removes the plugin on this click, with no confirmation; a reinstall brings it back.',
  },
  'components/settings/appearance/components/RefusedThemes.tsx': {
    count: 1,
    reason: 'Uninstall removes the refused theme on this click, with no confirmation.',
  },
  'components/custom-tools/WorkbenchEditor.tsx': {
    count: 1,
    reason: 'The save-conflict choice: "Overwrite with mine" destroys the other copy on this click; its other button is "Reload theirs", not a Cancel.',
  },
  'components/theme-specimens/specimens/common.tsx': {
    count: 2,
    reason: 'The theme specimen sheet shows the class itself so a theme author can see it.',
  },
  'lib/themes/hooks/common.ts': {
    count: 1,
    reason: 'Names the class as a theme hook family; it styles nothing.',
  },
}

const DESTRUCTIVE_WORDS = [
  'delete',
  'remove',
  'discard',
  'strike',
  'clear',
  'burn',
  'dissolve',
  'for good',
  'cannot be undone',
  'permanently',
]

const DANGER_VERBS = /^(Delete|Remove|Discard|Replace|Rebuild|Start over)\b/

const RED_CLASS = /\bqt-button-destructive\b(?!-)/g

const UNDO_ACTION = /action\s*:\s*\{[^}]*label\s*:\s*['"`]\s*undo\b/i

/** Read a quoted literal starting at `open` (the quote); returns its text and end index. */
function readQuoted(text: string, open: number): { value: string; end: number } {
  const quote = text[open]
  let i = open + 1
  let value = ''
  while (i < text.length && text[i] !== quote) {
    if (text[i] === '\\') {
      value += text[i + 1] ?? ''
      i += 2
      continue
    }
    value += text[i]
    i++
  }
  return { value, end: i }
}

/** Read a balanced `{…}` starting at `open`, skipping quoted strings. */
function readBraces(text: string, open: number): string {
  let depth = 0
  let i = open
  while (i < text.length) {
    const ch = text[i]
    if (ch === '"' || ch === "'" || ch === '`') {
      i = readQuoted(text, i).end + 1
      continue
    }
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return text.slice(open, i + 1)
    }
    i++
  }
  return text.slice(open)
}

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split('\n').length
}

interface ConfirmationFinding {
  rule: 1 | 2 | 3 | 5
  line: number
  detail: string
}

/** Rules 1, 2, 3 and 5 for one file's text (comments already stripped). */
function findConfirmationViolations(rel: string, text: string): ConfirmationFinding[] {
  const found: ConfirmationFinding[] = []

  const calls = /(?<![\w.])showConfirmation\s*\(/g
  for (const match of text.matchAll(calls)) {
    const start = match.index ?? 0
    // The overload signatures in lib/alert.tsx are declarations, not calls.
    if (/function\s+$/.test(text.slice(Math.max(0, start - 12), start))) continue
    let i = start + match[0].length
    while (/\s/.test(text[i] ?? '')) i++
    const first = text[i]
    if (first === "'" || first === '"' || first === '`') {
      const { value } = readQuoted(text, i)
      const lower = value.toLowerCase()
      const word = DESTRUCTIVE_WORDS.find((w) => lower.includes(w))
      if (word) found.push({ rule: 2, line: lineOf(text, start), detail: `string form asks about "${word}"` })
    } else if (first !== '{' && !FORWARDERS.has(rel)) {
      found.push({ rule: 1, line: lineOf(text, start), detail: 'showConfirmation called with a value, not a literal' })
    }
  }

  // Rule 3 covers every options literal handed to a confirmation, including
  // a ConfirmFn passed down the item families (requestConfirmation, confirm).
  const optionCalls = /(?<![\w.])(?:showConfirmation|requestConfirmation|confirm)\s*\(\s*\{/g
  for (const match of text.matchAll(optionCalls)) {
    const start = match.index ?? 0
    const literal = readBraces(text, start + match[0].length - 1)
    const label = /confirmLabel\s*:\s*([^\n]*)/.exec(literal)
    if (!label) continue
    const verbs = [...label[1].matchAll(/(['"`])((?:\\.|(?!\1).)*)\1/g)].map((m) => m[2])
    const dangerous = verbs.find((v) => DANGER_VERBS.test(v))
    if (dangerous && !/tone\s*:\s*['"`]danger['"`]/.test(literal)) {
      found.push({ rule: 3, line: lineOf(text, start), detail: `"${dangerous}" without tone: 'danger'` })
    }
  }

  for (const match of text.matchAll(new RegExp(UNDO_ACTION.source, 'gi'))) {
    found.push({ rule: 5, line: lineOf(text, match.index ?? 0), detail: 'a toast action labelled "Undo"' })
  }

  return found
}

/** Rule 4: how many red buttons each file outside the doors holds. */
function countRedButtons(files: ReadonlyArray<{ rel: string; text: string }>): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const { rel, text } of files) {
    if (RED_DOORS.has(rel)) continue
    const n = (text.match(RED_CLASS) ?? []).length
    if (n > 0) counts[rel] = n
  }
  return counts
}

describe('destructive confirmation chokepoint', () => {
  const files = readSourceFiles({ roots: ROOTS }).map(({ rel, text }) => ({ rel, text: stripComments(text) }))

  it('scans the tree', () => {
    expect(files.length).toBeGreaterThan(500)
    expect(files.some((f) => f.rel === 'lib/chat-utils.ts')).toBe(true)
  })

  it('every confirmation call follows rules 1, 2, 3 and 5', () => {
    const offenders = files.flatMap(({ rel, text }) =>
      findConfirmationViolations(rel, text).map((f) => `${rel}:${f.line} rule ${f.rule}: ${f.detail}`),
    )
    expect(offenders).toEqual([])
  })

  it('a red button lives only in the three confirmation components (rule 4)', () => {
    const baseline = Object.fromEntries(Object.entries(RED_BASELINE).map(([file, { count }]) => [file, count]))
    expect(compareWithBaseline(countRedButtons(files), baseline)).toEqual({ added: [], grown: [], shrunk: [], gone: [] })
  })

  it('every baseline entry gives a reason', () => {
    for (const { reason } of Object.values(RED_BASELINE)) expect(reason.length).toBeGreaterThan(20)
  })

  it('the doors themselves still draw the red button', () => {
    for (const door of RED_DOORS) {
      const source = files.find((f) => f.rel === door)
      expect(source?.text).toMatch(RED_CLASS)
    }
  })

  describe('the rules catch what they should', () => {
    const rules = (text: string, rel = 'components/example.tsx') =>
      findConfirmationViolations(rel, text).map((f) => f.rule)

    it('rule 1: a value instead of a literal', () => {
      expect(rules('await showConfirmation(message)')).toEqual([1])
      expect(rules('await showConfirmation(options)', 'components/item-browser/ItemControlDialogShell.tsx')).toEqual([])
      expect(rules('export function showConfirmation(message: string): Promise<boolean>')).toEqual([])
    })

    it('rule 2: a delete on the plain string form', () => {
      expect(rules("await showConfirmation('Are you sure you want to delete this chat?')")).toEqual([2])
      expect(rules('await showConfirmation(`Strike ${name} from the list?`)')).toEqual([2])
      expect(rules("await showConfirmation('Open the settings page?')")).toEqual([])
    })

    it('rule 3: a destructive verb without the danger tone', () => {
      expect(rules("showConfirmation({ body: 'x', confirmLabel: 'Delete chat' })")).toEqual([3])
      expect(rules("requestConfirmation({ body: 'x', confirmLabel: 'Discard changes' })")).toEqual([3])
      expect(rules("confirm({ body, confirmLabel: n === 1 ? 'Delete file' : 'Delete files' })")).toEqual([3])
      expect(rules("showConfirmation({ body: 'x', confirmLabel: 'Delete chat', tone: 'danger' })")).toEqual([])
      expect(rules("showConfirmation({ body: 'x', confirmLabel: 'Save anyway' })")).toEqual([])
    })

    it('rule 4: a red button outside the doors', () => {
      expect(
        countRedButtons([
          { rel: 'components/x.tsx', text: '<button className="qt-button qt-button-destructive">Delete</button>' },
          { rel: 'components/y.tsx', text: 'var(--qt-button-destructive-bg)' },
          { rel: 'components/ui/DestructiveActions.tsx', text: 'className="qt-button-destructive"' },
        ]),
      ).toEqual({ 'components/x.tsx': 1 })
    })

    it('rule 5: an Undo toast action', () => {
      expect(rules("showSuccessToast('Deleted', { action: { label: 'Undo', onClick: restore } })")).toEqual([5])
      expect(rules("showErrorToast('Failed', { action: { label: 'Retry', onClick: retry } })")).toEqual([])
    })
  })
})
