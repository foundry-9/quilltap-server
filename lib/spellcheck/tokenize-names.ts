/**
 * Character names as spell-checker dictionary words: the pure half of the
 * dictionary feed, shared by React's `useDictionaryFeed` and the Angular
 * shell bridge. Moved from `lib/spellcheck/useDictionaryFeed.ts` (5.0 port, A6).
 *
 * @module lib/spellcheck/tokenize-names
 */

const MAX_DICTIONARY_WORDS = 5000

/**
 * Split character names into individual dictionary tokens.
 *
 * - Splits on whitespace and Unicode punctuation
 * - Drops tokens shorter than 2 characters
 * - Drops pure-digit tokens
 * - Dedupes across all names
 * - Caps the total at MAX_DICTIONARY_WORDS (logs a warning if exceeded)
 */
export function tokenizeNames(names: string[]): string[] {
  const set = new Set<string>()
  for (const name of names) {
    if (!name) continue
    for (const token of name.split(/[\s\p{P}]+/u)) {
      if (token.length < 2) continue
      if (/^\d+$/.test(token)) continue
      set.add(token)
    }
  }
  const arr = Array.from(set)
  if (arr.length > MAX_DICTIONARY_WORDS) {
    console.warn(
      `[spellcheck-feed] dictionary set capped: ${arr.length} > ${MAX_DICTIONARY_WORDS}`,
    )
    return arr.slice(0, MAX_DICTIONARY_WORDS)
  }
  return arr
}
