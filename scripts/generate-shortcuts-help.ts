/**
 * generate-shortcuts-help.ts
 *
 * Regenerates `help/keyboard-shortcuts.md` from the shortcut registry
 * (`lib/keyboard/shortcuts.ts`), the one list of Quilltap's keyboard
 * shortcuts. The `?` dialog (`web/src/app/workspace/shortcuts-dialog.ts`) reads
 * the same registry, so the page and the dialog never disagree.
 *
 * Run after adding, removing or rebinding a shortcut, or changing its words:
 *
 *   npm run generate:shortcuts-help
 *
 * `--check` generates in memory, compares with the committed file and exits 1
 * when it is stale, writing nothing (`npm run lint` runs it).
 *
 * The page is plain American English (docs/developer/rules/help-docs.md).
 * Its fixed prose is here; the tables come from the registry.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { formatChord } from '../lib/keyboard/chords'
import {
  OLDER_SHORTCUTS_HEADING,
  OLDER_SHORTCUTS_NOTE,
  SHORTCUTS,
  SHORTCUT_SCOPES,
  type ShortcutDef,
} from '../lib/keyboard/shortcuts'

const SLUG = 'keyboard-shortcuts'
const HELP_DIR = join(process.cwd(), 'help')
const OUT_PATH = join(HELP_DIR, `${SLUG}.md`)

/** One line for each help page a shortcut points to, for Related Pages. */
const RELATED_LINES: Record<string, string> = {
  'tabbed-workspace': 'tabs, panes and moving between them',
  search: 'searching chats, characters, documents and memories',
  ariel: 'Terminal Mode and terminals in a chat',
  scriptorium: 'documents and Document Mode in a chat',
  'system-llm-logs': 'the LLM Inspector and what it records',
  'chat-settings-composer': 'how Enter behaves in the message box, and other typing settings',
  settings: 'the Settings page and its search',
}

const ALL: readonly ShortcutDef[] = SHORTCUTS

/** A key combination as inline code; a backtick inside needs a longer fence. */
function code(text: string): string {
  return text.includes('`') ? `\`\` ${text} \`\`` : `\`${text}\``
}

function keys(chords: readonly string[], mac: boolean): string {
  return chords.map((chord) => code(formatChord(chord, mac))).join(' or ')
}

function helpTitle(slug: string): string {
  const path = join(HELP_DIR, `${slug}.md`)
  if (!existsSync(path)) throw new Error(`Shortcut help page help/${slug}.md does not exist`)
  const title = /^# (.+)$/m.exec(readFileSync(path, 'utf8'))?.[1]
  if (!title) throw new Error(`help/${slug}.md has no "# " title`)
  return title.trim()
}

function table(defs: readonly ShortcutDef[], older: boolean): string {
  const rows = defs.map((def) => {
    const chords = older ? (def.desktopOnlyChords ?? []) : def.chords
    const typing = def.inFields ? 'Yes' : 'No'
    return `| ${def.label} | ${keys(chords, true)} | ${keys(chords, false)} | ${typing} |`
  })
  return ['| What it does | Mac | Windows and Linux | While typing |', '|---|---|---|---|', ...rows].join('\n')
}

function moreLine(defs: readonly ShortcutDef[]): string {
  const slugs = [...new Set(defs.map((def) => def.help))].filter((slug) => slug !== SLUG)
  if (slugs.length === 0) return ''
  return `\n\nMore about these: ${slugs.map((slug) => `[${helpTitle(slug)}](${slug}.md)`).join(', ')}.`
}

function render(): string {
  const sections: string[] = []

  for (const { scope, pageHeading, where } of SHORTCUT_SCOPES) {
    const defs = ALL.filter((def) => def.scope === scope)
    if (defs.length === 0) continue
    sections.push(`## ${pageHeading}\n\n${where}\n\n${table(defs, false)}${moreLine(defs)}`)
  }

  const older = ALL.filter((def) => (def.desktopOnlyChords ?? []).length > 0)
  if (older.length > 0) {
    sections.push(
      `## ${OLDER_SHORTCUTS_HEADING}\n\n${OLDER_SHORTCUTS_NOTE} The shortcuts above do the same things and work everywhere.\n\n${table(older, true)}`,
    )
  }

  const relatedSlugs = [...new Set(ALL.map((def) => def.help))].filter((slug) => slug !== SLUG)
  for (const slug of relatedSlugs) {
    if (!RELATED_LINES[slug]) {
      throw new Error(`Add a Related Pages line for help/${slug}.md to RELATED_LINES in scripts/generate-shortcuts-help.ts`)
    }
  }
  const related = [
    ...relatedSlugs.map((slug) => `- [${helpTitle(slug)}](${slug}.md) — ${RELATED_LINES[slug]}`),
    '- [The Rail and Its Menus](navigation.md) — moving around Quilltap with the keyboard and the mouse',
  ]

  return `---
url: *
---

# Keyboard Shortcuts

> **[Open this page in Quilltap](/)**

A keyboard shortcut is a key, or a few keys pressed together, that does something without the mouse. This page lists every shortcut Quilltap has. To see the same list inside Quilltap, press **?** anywhere outside a text field.

## How the keys are written

On a Mac, Quilltap uses **Cmd** where Windows and Linux use **Ctrl**, and **Option** where they use **Alt**. Terminal Mode is the one exception: it uses the **Control** key on every computer, a Mac included.

Shortcuts that hold Cmd, Ctrl, Option or Alt go by where a key sits on the keyboard, not by the character it types. That is why they work on a Mac, where holding Option changes the character a key types, and with keyboard layouts other than US English. Press the key in the place where W, the digits 1 to 9, \\\\, [ or ] sits on a US keyboard.

The **?** and **/** shortcuts go by the character instead: press whichever keys type ? or / on your keyboard.

A shortcut needs exactly the keys shown. Holding an extra key, such as Shift, makes it a different combination that does nothing.

The **While typing** column says whether a shortcut works while the cursor is in a text field, such as the message box or a search box. Where it says No, typing the key types it as usual. No shortcut on this page acts while a dialog is open.

${sections.join('\n\n')}

## If a shortcut does nothing

- **The cursor is in a text field.** Most shortcuts are off while you type, so that typing a ? or / puts the character in the field. Click outside the field first, or check the **While typing** column.
- **A dialog is open.** Shortcuts wait until the dialog is closed.
- **The browser or the computer took the keys.** Web browsers keep some key combinations for their own tabs and windows, and some desktops keep combinations for switching workspaces. Quilltap's main shortcuts are chosen to avoid those. The older shortcuts listed above work in the Quilltap desktop app but often not in a browser.
- **The wrong modifier key.** On a Mac most shortcuts use **Cmd**, not **Control**. Terminal Mode is the exception and uses **Control**.
- **A chat shortcut in the wrong pane.** In a split workspace, chat shortcuts act on the chat in the pane you last clicked. Click in the chat first.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

\`help_navigate(url: "/")\`

## Related Pages

${related.join('\n')}
`
}

const content = render()

if (process.argv.includes('--check')) {
  const committed = existsSync(OUT_PATH) ? readFileSync(OUT_PATH, 'utf8') : null
  if (committed !== content) {
    console.error(
      `check-shortcuts-help: help/${SLUG}.md is ${committed === null ? 'missing' : 'stale'}: run \`npm run generate:shortcuts-help\`.`,
    )
    process.exit(1)
  }
  console.log(`check-shortcuts-help: help/${SLUG}.md is current.`)
} else {
  writeFileSync(OUT_PATH, content, 'utf8')
  console.log(`Wrote ${ALL.length} shortcuts to help/${SLUG}.md`)
}
