/**
 * The shortcut registry: every keyboard shortcut Quilltap answers, in one list.
 *
 * The handlers (`shortcut(id, …)` for a document-level shortcut,
 * `matchShortcut(e, id)` inside an element's own key handler), the generated
 * help page (`help/keyboard-shortcuts.md`, from
 * `scripts/generate-shortcuts-help.ts`) and the `?` dialog
 * (`web/src/app/workspace/shortcuts-dialog.ts`) all read it, so a chord is
 * changed here and nowhere else.
 *
 * `chords` are bound everywhere and the first is the one shown.
 * `desktopOnlyChords` are older chords that stay bound: the desktop app
 * receives them, but a web browser usually keeps them for its own tabs.
 *
 * Widget-local keys (arrows inside an open menu, picker or lightbox, Escape on
 * a popover) are not shortcuts and are not listed here.
 *
 * @module lib/keyboard/shortcuts
 */

import { matchChord, formatChord, type ChordEvent, type ChordMatch } from './chords'
import { isMacKeyboard } from './platform'

export type ShortcutScope = 'global' | 'workspace' | 'tab-strip' | 'salon' | 'composer' | 'settings'

export interface ShortcutDef {
  id: string
  /** All bound everywhere; the first is the one shown. */
  chords: readonly string[]
  /** Older chords still bound; a browser usually keeps them for itself. */
  desktopOnlyChords?: readonly string[]
  scope: ShortcutScope
  /** Plain words for the list. */
  label: string
  /** The help page (file name in `help/`, no extension) that explains it. */
  help: string
  /** Fires while focus is in an input, a text area or editable text. */
  inFields: boolean
}

export const SHORTCUTS = [
  {
    id: 'search.focus',
    chords: ['Primary+KeyK'],
    scope: 'global',
    label: 'Search Quilltap',
    help: 'search',
    inFields: true,
  },
  {
    id: 'shortcuts.show',
    chords: ["'?'"],
    scope: 'global',
    label: 'Show the list of keyboard shortcuts',
    help: 'keyboard-shortcuts',
    inFields: false,
  },
  {
    id: 'workspace.next-tab',
    chords: ['Primary+Alt+BracketRight'],
    desktopOnlyChords: ['Primary+Alt+ArrowRight'],
    scope: 'workspace',
    label: 'Next tab in the current pane',
    help: 'tabbed-workspace',
    inFields: false,
  },
  {
    id: 'workspace.prev-tab',
    chords: ['Primary+Alt+BracketLeft'],
    desktopOnlyChords: ['Primary+Alt+ArrowLeft'],
    scope: 'workspace',
    label: 'Previous tab in the current pane',
    help: 'tabbed-workspace',
    inFields: false,
  },
  {
    id: 'workspace.go-to-tab',
    chords: ['Primary+Alt+Digit1-9'],
    scope: 'workspace',
    label: 'Go to the first through ninth tab in the current pane',
    help: 'tabbed-workspace',
    inFields: false,
  },
  {
    id: 'workspace.close-tab',
    chords: ['Primary+Alt+KeyW'],
    scope: 'workspace',
    label: 'Close the current tab',
    help: 'tabbed-workspace',
    inFields: false,
  },
  {
    id: 'workspace.toggle-split',
    chords: ['Primary+Alt+Backslash'],
    scope: 'workspace',
    label: 'Split the workspace, or rejoin the panes',
    help: 'tabbed-workspace',
    inFields: false,
  },
  {
    id: 'tab-strip.close',
    chords: ['Delete', 'Backspace'],
    scope: 'tab-strip',
    label: 'Close the focused tab',
    help: 'tabbed-workspace',
    inFields: false,
  },
  {
    id: 'salon.toggle-terminal',
    chords: ['Ctrl+Backquote'],
    desktopOnlyChords: ['Primary+Shift+KeyT'],
    scope: 'salon',
    label: 'Open or close Terminal Mode',
    help: 'ariel',
    inFields: true,
  },
  {
    id: 'salon.toggle-document',
    chords: ['Primary+Shift+KeyD'],
    scope: 'salon',
    label: 'Open or close Document Mode',
    help: 'scriptorium',
    inFields: true,
  },
  {
    id: 'salon.toggle-focus',
    chords: ['Primary+Shift+KeyF'],
    scope: 'salon',
    label: 'Maximize the open document, or show the chat beside it again',
    help: 'scriptorium',
    inFields: true,
  },
  {
    id: 'salon.toggle-inspector',
    chords: ['Primary+Shift+KeyL'],
    scope: 'salon',
    label: 'Open or close the LLM Inspector',
    help: 'system-llm-logs',
    inFields: true,
  },
  {
    id: 'salon.exit-focus',
    chords: ['Escape'],
    scope: 'salon',
    label: 'Take a maximized document or terminal back to the split layout',
    help: 'scriptorium',
    inFields: false,
  },
  {
    id: 'composer.send',
    chords: ['Enter'],
    scope: 'composer',
    label: 'Send the message (chat mode)',
    help: 'chat-settings-composer',
    inFields: true,
  },
  {
    id: 'composer.newline',
    chords: ['Shift+Enter'],
    scope: 'composer',
    label: 'Start a new line (chat mode)',
    help: 'chat-settings-composer',
    inFields: true,
  },
  {
    id: 'composer.send-composition',
    chords: ['Primary+Enter'],
    scope: 'composer',
    label: 'Send the message (composition mode)',
    help: 'chat-settings-composer',
    inFields: true,
  },
  {
    id: 'composer.send-fact',
    chords: ['Primary+Shift+Enter'],
    scope: 'composer',
    label: 'Send the message as an established fact',
    help: 'chat-settings-composer',
    inFields: true,
  },
  {
    id: 'settings.search',
    chords: ["'/'"],
    scope: 'settings',
    label: 'Search the settings',
    help: 'settings',
    inFields: false,
  },
] as const satisfies readonly ShortcutDef[]

export type ShortcutId = (typeof SHORTCUTS)[number]['id']

/** The scopes in the order the list shows them: the dialog's heading, the help page's, and where they work. */
export const SHORTCUT_SCOPES: readonly { scope: ShortcutScope; heading: string; pageHeading: string; where: string }[] = [
  { scope: 'global', heading: 'Anywhere', pageHeading: 'Shortcuts that work anywhere', where: 'Anywhere in Quilltap.' },
  { scope: 'workspace', heading: 'Tabs and panes', pageHeading: 'Shortcuts for tabs and panes', where: 'Anywhere in the tabbed workspace, outside a text field.' },
  { scope: 'tab-strip', heading: 'The tab strip', pageHeading: 'Shortcuts in the tab strip', where: 'When a tab in the tab strip has keyboard focus.' },
  { scope: 'salon', heading: 'In a chat', pageHeading: 'Shortcuts in a chat', where: 'In the chat you are looking at.' },
  { scope: 'composer', heading: 'The message box', pageHeading: 'Shortcuts in the message box', where: "While you are typing in a chat's message box." },
  { scope: 'settings', heading: 'Settings', pageHeading: 'Shortcuts on the Settings page', where: 'On the Settings page, outside a text field.' },
]

/** Heading and note for the older chords, shared by the help page and the dialog. */
export const OLDER_SHORTCUTS_HEADING = 'Older shortcuts in the desktop app'
export const OLDER_SHORTCUTS_NOTE =
  "These still work in the Quilltap desktop app. In a web browser they usually do nothing or act on the browser's own tabs, because the browser keeps those keys for itself."

const BY_ID: ReadonlyMap<string, ShortcutDef> = new Map(SHORTCUTS.map((s) => [s.id, s as ShortcutDef]))

export function getShortcut(id: ShortcutId): ShortcutDef {
  const def = BY_ID.get(id)
  if (!def) throw new Error(`Unknown shortcut "${id}"`)
  return def
}

/** Every chord a shortcut answers: its own and its older desktop ones. */
export function boundChords(def: ShortcutDef): readonly string[] {
  return [...def.chords, ...(def.desktopOnlyChords ?? [])]
}

/**
 * Whether a key event is this shortcut, by any of its chords. For an element's
 * own key handler; a document-level shortcut uses `shortcut()`
 * (`web/src/app/workspace/shortcut.ts`).
 */
export function matchShortcut(e: ChordEvent, id: ShortcutId, mac: boolean = isMacKeyboard()): ChordMatch {
  for (const chord of boundChords(getShortcut(id))) {
    const match = matchChord(e, chord, mac)
    if (match) return match
  }
  return false
}

/** The chord a shortcut is shown by, in one platform's words (`Cmd+Shift+D`). */
export function shortcutLabel(id: ShortcutId, mac: boolean): string {
  return formatChord(getShortcut(id).chords[0], mac)
}
