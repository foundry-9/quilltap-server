/**
 * What the alias field adds when a person types or pastes words into it.
 * Shared by the React and the Angular alias fields (the Atlas's and the
 * disguise editor's). Client-safe: pure.
 *
 * @module lib/atlas/alias-terms
 */

import { ATLAS_MAX_ALIASES } from '@/lib/schemas/atlas.types'
import { foldName as fold } from '@/lib/utils/fold-name'

/** Append the comma-separated words of `text` to `aliases`, skipping repeats and the name. */
export function addAliasTerms(aliases: readonly string[], text: string, name = '', max = ATLAS_MAX_ALIASES): string[] {
  const seen = new Set(aliases.map(fold))
  if (name.trim()) seen.add(fold(name))
  const out = [...aliases]
  for (const raw of text.split(',')) {
    const term = raw.trim()
    if (!term || seen.has(fold(term)) || out.length >= max) continue
    seen.add(fold(term))
    out.push(term)
  }
  return out
}
