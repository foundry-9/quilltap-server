/**
 * The emoji field's framework-free parts (`components/ui/emoji-field.tsx` and
 * its Angular port `web/src/app/ui/emoji-field.ts`): reading a plain
 * `<input>` for the engine, and what a committed value becomes.
 *
 * @module lib/char-insert/field
 */

import { findTrigger } from './trigger';
import { findByAlias } from './search';
import { EMOJI_PROFILE } from './profiles/emoji';
import type { CharIndex } from './types';

/** Rows visible at once; the menu scrolls with the keyboard beyond this. */
export const MENU_LIMIT = 10;

/** The open trigger the menu is answering. */
export interface ActiveTrigger {
  start: number;
  end: number;
  query: string;
}

/** The text up to the caret, or null while the caret is a range. */
export function textBeforeCaret(input: HTMLInputElement): string | null {
  const { selectionStart, selectionEnd, value } = input;
  if (selectionStart === null || selectionStart !== selectionEnd) return null;
  return value.slice(0, selectionStart);
}

/**
 * The emoji a committed value becomes: exactly an open shortcode with an exact
 * match (`:smile`) is converted; anything else is left as typed.
 */
export function convertWholeShortcode(index: CharIndex | null, value: string): string {
  if (!index) return value;
  const match = findTrigger(value, EMOJI_PROFILE.trigger);
  if (!match || match.start !== 0 || match.closed || match.end !== value.length) return value;
  return findByAlias(index, match.query, { caseSensitive: EMOJI_PROFILE.caseSensitiveAliases })?.char ?? value;
}
