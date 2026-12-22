/**
 * The one document-level listener behind a registry shortcut, without a
 * framework: React's `useShortcut` (`lib/keyboard/use-shortcut.ts`) and the
 * Angular `shortcut()` binding (`web/src/app/workspace/shortcut.ts`) both call
 * {@link listenForShortcut}, so the two answer a key by the same rules.
 *
 * Before the handler runs the listener:
 *
 *  - checks `enabled` (a boolean, or a function asked at key time, for a
 *    check that reads the DOM, such as "is this page showing");
 *  - skips an event whose target takes typing, unless the entry is `inFields`;
 *  - skips an event from inside an open dialog, which owns its own keys;
 *  - matches the event against the entry's chords and its older
 *    `desktopOnlyChords`.
 *
 * The handler gets the event and the match (`{ digit }` for a `Digit1-9`
 * chord). It returns `false` to say it did nothing; otherwise the listener
 * calls `preventDefault`, so the browser does not act on a key Quilltap used.
 *
 * @module lib/keyboard/shortcut-listener
 */

import type { ChordMatch } from './chords'
import { getShortcut, matchShortcut, type ShortcutId } from './shortcuts'
import { isEditableTarget, isFromDialog } from './targets'

export interface ShortcutOptions {
  /** Whether this shortcut answers now. A function is asked at key time. Default true. */
  enabled?: boolean | (() => boolean)
}

export type ShortcutHandler = (event: KeyboardEvent, match: Exclude<ChordMatch, false>) => void | boolean

/**
 * Listen at the document for the shortcut `id`. `latest` is asked at key time
 * for the handler and options in force, so a caller never re-binds. Returns
 * the function that stops listening.
 */
export function listenForShortcut(
  id: ShortcutId,
  latest: () => { handler: ShortcutHandler; options: ShortcutOptions },
): () => void {
  const def = getShortcut(id)
  const onKeyDown = (event: KeyboardEvent) => {
    const { handler: run, options: opts } = latest()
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
}
