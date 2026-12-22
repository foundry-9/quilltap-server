/**
 * The inline character typeahead's decisions that are not the search itself:
 * what a query's menu lists, what the menu-free commit resolves to, and how an
 * entry reads as a menu row. Shared by React's `CharTypeaheadPlugin` and the
 * Angular editor's `charTypeaheadPlugin`.
 *
 * Tier B, like its siblings: imports nothing but them.
 *
 * @module lib/char-insert/typeahead
 */

import { findByAlias, findByCodePoint, searchChars } from './search';
import type { CharEntry, CharIndex, CharProfile } from './types';

/** An entry as a typeahead menu row (the shape of `TypeaheadRow`, `lib/ui/typeahead.ts`). */
export function charMenuRow(
  profile: CharProfile,
  entry: CharEntry,
): { key: string; glyph: string; label: string; detail: string | undefined } {
  return {
    key: entry.char,
    glyph: entry.char,
    label: entry.name,
    detail: entry.aliases[0] ? profile.ui.formatAlias(entry.aliases[0]) : undefined,
  };
}

/**
 * Resolve a query to the single character the menu-free commit path should
 * insert, or null to leave the literal text alone rather than guess.
 */
export function resolveExactChar(profile: CharProfile, index: CharIndex, query: string): CharEntry | null {
  const byAlias = findByAlias(index, query, { caseSensitive: profile.caseSensitiveAliases });
  if (byAlias) return byAlias;
  if (profile.codePointQueries) return findByCodePoint(index, query);
  return null;
}

/** The entries a query's menu lists, best first, at most `limit`. */
export function charMenuEntries(profile: CharProfile, index: CharIndex, query: string, limit: number): CharEntry[] {
  const results = searchChars(index, query, limit);

  // A code-point query resolves arithmetically, so it can name a character the
  // curation dropped. Put it first — someone who typed `→` asked for
  // exactly one thing.
  if (profile.codePointQueries) {
    const direct = findByCodePoint(index, query);
    if (direct) {
      return [direct, ...results.filter((entry) => entry.char !== direct.char)].slice(0, limit);
    }
  }

  return results;
}
