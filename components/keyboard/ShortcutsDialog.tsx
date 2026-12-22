'use client'

/**
 * The keyboard shortcuts list, opened by `?` (`shortcuts.show`).
 *
 * Renders the registry (`lib/keyboard/shortcuts.ts`) with `formatChord` for
 * this computer's platform: the same list `help/keyboard-shortcuts.md` is
 * generated from, so the two never disagree. `ShortcutsDialogHost` is mounted
 * once by the app layout and owns the `?` key.
 *
 * @module components/keyboard/ShortcutsDialog
 */

import { useState } from 'react'
import { BaseModal } from '@/components/ui/BaseModal'
import { formatChord } from '@/lib/keyboard/chords'
import {
  OLDER_SHORTCUTS_HEADING,
  OLDER_SHORTCUTS_NOTE,
  SHORTCUTS,
  SHORTCUT_SCOPES,
  type ShortcutDef,
} from '@/lib/keyboard/shortcuts'
import { useMacKeyboard, useShortcut } from '@/lib/keyboard/use-shortcut'

const KBD_CLASS = 'px-1.5 py-0.5 qt-bg-accent qt-text-on-accent rounded'

function Keys({ chords, mac }: { chords: readonly string[]; mac: boolean }) {
  return (
    <span>
      {chords.map((chord, i) => (
        <span key={chord}>
          {i > 0 && <span className="qt-text-xs"> or </span>}
          <kbd className={KBD_CLASS}>{formatChord(chord, mac)}</kbd>
        </span>
      ))}
    </span>
  )
}

function ShortcutRows({ defs, mac, older }: { defs: readonly ShortcutDef[]; mac: boolean; older?: boolean }) {
  return (
    <ul className="space-y-1">
      {defs.map((def) => (
        <li key={def.id} className="flex justify-between gap-4 qt-text-small">
          <span>{def.label}</span>
          <Keys chords={older ? (def.desktopOnlyChords ?? []) : def.chords} mac={mac} />
        </li>
      ))}
    </ul>
  )
}

export function ShortcutsDialog({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const mac = useMacKeyboard()
  const all: readonly ShortcutDef[] = SHORTCUTS
  const older = all.filter((def) => def.desktopOnlyChords && def.desktopOnlyChords.length > 0)

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      title="Keyboard Shortcuts"
      subtitle="The house's secret handshakes, for the operator in a hurry."
      maxWidth="2xl"
      dirty={false}
      showCloseButton
    >
      {/* Focusable, so the keyboard can scroll the list: nothing inside it takes focus (WCAG 2.1.1). */}
      <div className="space-y-4" tabIndex={0} role="group" aria-label="Keyboard Shortcuts">
        {SHORTCUT_SCOPES.map(({ scope, heading, where }) => {
          const defs = all.filter((def) => def.scope === scope)
          if (defs.length === 0) return null
          return (
            <section key={scope} aria-labelledby={`shortcuts-heading-${scope}`}>
              <h3 id={`shortcuts-heading-${scope}`} className="qt-heading-4">{heading}</h3>
              <p className="qt-text-xs mb-1">{where}</p>
              <ShortcutRows defs={defs} mac={mac} />
            </section>
          )
        })}
        {older.length > 0 && (
          <section aria-labelledby="shortcuts-heading-older">
            <h3 id="shortcuts-heading-older" className="qt-heading-4">{OLDER_SHORTCUTS_HEADING}</h3>
            <p className="qt-text-xs mb-1">{OLDER_SHORTCUTS_NOTE}</p>
            <ShortcutRows defs={older} mac={mac} older />
          </section>
        )}
      </div>
    </BaseModal>
  )
}

/** Mounted once by the app layout: `?` outside a text field opens the list. */
export function ShortcutsDialogHost() {
  const [open, setOpen] = useState(false)
  useShortcut('shortcuts.show', () => {
    setOpen(true)
  })
  return <ShortcutsDialog isOpen={open} onClose={() => setOpen(false)} />
}
