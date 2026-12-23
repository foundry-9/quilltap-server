/**
 * The lorebook import dialog's words: what is left out, what does not come
 * along from SillyTavern, and why a chosen file could not be read. Shared by
 * the React and the Angular dialogs. Client-safe: pure.
 *
 * @module lib/atlas/lorebook-words
 */

import {
  LorebookFormatError,
  type CardLorebookSummary,
  type LorebookImportLosses,
  type LorebookSkip,
} from '@/lib/sillytavern/lorebook'

export type AtlasLorebookImportSource =
  | { kind: 'file' }
  | { kind: 'card'; characterId: string; summary: CardLorebookSummary }

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`
}

/** The plain-spoken account of what SillyTavern behaviour does not come along. */
export function lossLines(losses: LorebookImportLosses): string[] {
  const lines: string[] = []
  if (losses.secondaryKeys > 0) {
    lines.push(`${plural(losses.secondaryKeys, 'entry', 'entries')} had secondary keys. Those conditions are set aside: the entry answers to its own keys alone.`)
  }
  if (losses.regexKeys > 0) {
    lines.push(`${plural(losses.regexKeys, 'regular-expression key')} cannot be an alias and ${losses.regexKeys === 1 ? 'is' : 'are'} left behind.`)
  }
  if (losses.droppedKeys > 0) {
    lines.push(`${plural(losses.droppedKeys, 'key')} past the fifty-alias limit (or longer than 200 characters) ${losses.droppedKeys === 1 ? 'is' : 'are'} left behind.`)
  }
  if (losses.renamed > 0) {
    lines.push(`${plural(losses.renamed, 'entry', 'entries')} shared a name with another in the book and ${losses.renamed === 1 ? 'was' : 'were'} given a number, as "Name (2)".`)
  }
  return lines
}

export const SKIP_WORDS: Record<LorebookSkip['reason'], string> = {
  'no-name': 'had neither a title nor a key to be called by',
  'no-content': 'had no text',
  'name-taken': 'is already in this atlas',
}

/** Why the chosen file could not be read. */
export function lorebookReadError(err: unknown): string {
  return err instanceof LorebookFormatError
    ? err.message
    : err instanceof SyntaxError
      ? 'That file is not JSON. A SillyTavern lorebook is a .json file.'
      : 'That file could not be read.'
}

/** A book's folder under the folder being browsed. */
export function joinUnder(base: string, name: string): string {
  if (!name) return base
  return base ? `${base}/${name}` : name
}
