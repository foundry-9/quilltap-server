/**
 * Finding names in text — the one regex behind every name scan, so the model
 * and the operator agree on what counts as a mention.
 *
 * Case-sensitive and letter-bounded: an alias like "Doc" or "Ember" is a common
 * word in lower case, and "Vergilian" is not Vergil. Longer tokens win, so
 * "Mrs. Sebold" is preferred over "Sebold". Pure and client-safe.
 *
 * This builds a matcher over one set of names and says nothing of whose they
 * are. **A scan for people goes through the roster** (`lib/chat/name-roster.ts`),
 * which pools everyone's names into one matcher and gives each stretch of text
 * to one person; a matcher built per person lets "Marie" claim the first word
 * of "Marie Red Cloud". The only other callers are the Atlas's matcher
 * (`lib/atlas/match.ts`) and the chip markers (`lib/chat/mention-markers.ts`),
 * which place a name the server has already read. A grep-test holds the list.
 */

import { escapeRegex } from '@/lib/utils/regex'

/**
 * A global matcher for any of `names` (a name and its aliases), or null when
 * none is usable. Callers reset `lastIndex` before reuse.
 *
 * `caseInsensitive` (default `false`, which every people-matcher keeps) folds
 * case: the Atlas's things are common nouns ("the car", "Car"), where a
 * person's alias is not (`lib/atlas/match.ts`).
 */
export function buildNameMatcher(
  names: ReadonlyArray<string | null | undefined>,
  opts: { caseInsensitive?: boolean } = {},
): RegExp | null {
  const caseInsensitive = opts.caseInsensitive === true
  const tokens = new Map<string, string>()
  for (const token of names) {
    const trimmed = token?.trim()
    if (!trimmed) continue
    const key = caseInsensitive ? trimmed.toLowerCase() : trimmed
    if (!tokens.has(key)) tokens.set(key, trimmed)
  }
  if (tokens.size === 0) return null
  const alternation = Array.from(tokens.values())
    .sort((a, b) => b.length - a.length)
    .map(escapeRegex)
    .join('|')
  return new RegExp(`(?<![\\p{L}\\p{N}_])(?:${alternation})(?![\\p{L}\\p{N}_])`, caseInsensitive ? 'giu' : 'gu')
}

