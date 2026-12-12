/**
 * Return on a touch keyboard.
 *
 * A phone or tablet keyboard has no Shift key held under the thumb, so in the
 * Salon's chat mode a plain Return there adds a new line and only the Send
 * button (or `composer.send-composition`) sends. The rule holds while the
 * primary pointer is coarse (`(pointer: coarse)`) and the browser's setting is
 * `'newline'`, the default. The setting belongs to the device, not the
 * instance: it is kept in this browser's `localStorage` (through
 * `usePersistentState`, by `TouchReturnProvider`) and never reaches the
 * database, an export or a backup.
 *
 * The pointer is asked when the key is pressed, never once at mount: a tablet
 * can gain or lose a keyboard and trackpad while a chat is open.
 *
 * @module lib/keyboard/touch-return
 */

import type { PersistentStateCodec } from '@/hooks/usePersistentState'

/** What a plain Return does in chat mode on a touch keyboard. */
export type TouchReturn = 'newline' | 'send'

/** The `localStorage` key of the per-browser setting. */
export const TOUCH_RETURN_STORAGE_KEY = 'quilltap:composer:touch-return'

/** On by default: Return adds a new line on a touch keyboard. */
export const DEFAULT_TOUCH_RETURN: TouchReturn = 'newline'

/** Stored as the bare word; anything else is ignored and the default kept. */
export const touchReturnCodec: PersistentStateCodec<TouchReturn> = {
  parse: (raw) => (raw === 'newline' || raw === 'send' ? raw : undefined),
  serialize: (value) => value,
}

/** The media query for a touch screen as the primary pointer. */
export const COARSE_POINTER_QUERY = '(pointer: coarse)'

/** Whether the primary pointer is coarse right now. False where `matchMedia` is missing. */
export function isCoarsePointer(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia(COARSE_POINTER_QUERY).matches
}

/**
 * Whether a plain Return in chat mode should add a new line instead of
 * sending: the setting says so and, asked now, the pointer is coarse.
 */
export function touchReturnAddsNewline(setting: TouchReturn): boolean {
  return setting === 'newline' && isCoarsePointer()
}
