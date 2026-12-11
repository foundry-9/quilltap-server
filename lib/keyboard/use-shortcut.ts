'use client'

/**
 * `useShortcut` — the one way a component answers a document-level keyboard
 * shortcut from the registry (`lib/keyboard/shortcuts.ts`).
 *
 * Each call adds one `document` keydown listener for the life of the
 * component. The handler and the options are read through a ref, so the
 * listener never re-binds on a render. Before the handler runs the hook:
 *
 *  - checks `enabled` (a boolean, or a function asked at key time — for a
 *    check that reads the DOM, such as "is this page showing");
 *  - skips an event whose target takes typing, unless the entry is `inFields`;
 *  - skips an event from inside an open dialog, which owns its own keys;
 *  - matches the event against the entry's chords and its older
 *    `desktopOnlyChords`.
 *
 * The handler gets the event and the match (`{ digit }` for a `Digit1-9`
 * chord). It returns `false` to say it did nothing; otherwise the hook calls
 * `preventDefault`, so the browser does not act on a key Quilltap used.
 *
 * Keys handled inside an element's own handler (the tab strip, the composer's
 * Lexical Enter command) call `matchShortcut(e, id)` instead.
 *
 * @module lib/keyboard/use-shortcut
 */

import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { ChordMatch } from './chords'
import { getShortcut, matchShortcut, type ShortcutId } from './shortcuts'
import { isEditableTarget, isFromDialog } from './targets'
import { isMacKeyboard } from './platform'

export interface UseShortcutOptions {
  /** Whether this shortcut answers now. A function is asked at key time. Default true. */
  enabled?: boolean | (() => boolean)
}

export type ShortcutHandler = (event: KeyboardEvent, match: Exclude<ChordMatch, false>) => void | boolean

export function useShortcut(id: ShortcutId, handler: ShortcutHandler, options: UseShortcutOptions = {}): void {
  const latest = useRef({ handler, options })
  useEffect(() => {
    latest.current = { handler, options }
  })

  useEffect(() => {
    const def = getShortcut(id)
    const onKeyDown = (event: KeyboardEvent) => {
      const { handler: run, options: opts } = latest.current
      const enabled = typeof opts.enabled === 'function' ? opts.enabled() : (opts.enabled ?? true)
      if (!enabled) return
      if (!def.inFields && isEditableTarget(event.target)) return
      if (isFromDialog(event)) return
      const match = matchShortcut(event, id)
      if (!match) return
      if (run(event, match) === false) return
      event.preventDefault()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [id])
}

function subscribeNever(): () => void {
  return () => {}
}

/**
 * The platform for showing a key to a person: false while the server renders
 * and during hydration (so the markup matches), the browser's answer after.
 */
export function useMacKeyboard(): boolean {
  return useSyncExternalStore(subscribeNever, isMacKeyboard, () => false)
}
