/**
 * Text-replacement rules, compiled for lookup.
 *
 * The pure half of `useTextReplacementRules`: a rule list becomes two O(1)
 * lookup maps, and a typed word is looked up in them. One copy for the React
 * hook (`./useTextReplacementRules`), the Lexical `TextReplacementPlugin` and
 * the Angular editor's plugin (`web/src/app/editor/text-replacement-plugin.ts`).
 *
 * - `caseSensitive` — keyed by exact `fromText`
 * - `caseInsensitive` — keyed by `fromText.toLowerCase()`
 *
 * @module lib/text-replacement/rules
 */

import type { TextReplacementRule } from '@/lib/schemas/text-replacement.types'

export interface CompiledRules {
  caseSensitive: Map<string, string>
  caseInsensitive: Map<string, string>
  empty: boolean
}

export const EMPTY_COMPILED: CompiledRules = {
  caseSensitive: new Map(),
  caseInsensitive: new Map(),
  empty: true,
}

/**
 * Pure helper exposed for tests. Compiles a list of rules into two lookup
 * maps. Disabled rules are skipped at compile time. Within each map the last
 * entry wins — the plugin reports collisions at the API layer, so this only
 * affects pathological/test inputs.
 */
export function compileRules(rules: TextReplacementRule[]): CompiledRules {
  if (rules.length === 0) return EMPTY_COMPILED

  const caseSensitive = new Map<string, string>()
  const caseInsensitive = new Map<string, string>()

  for (const rule of rules) {
    if (!rule.enabled) continue
    if (rule.caseSensitive) {
      caseSensitive.set(rule.fromText, rule.toText)
    } else {
      caseInsensitive.set(rule.fromText.toLowerCase(), rule.toText)
    }
  }

  const empty = caseSensitive.size === 0 && caseInsensitive.size === 0
  return { caseSensitive, caseInsensitive, empty }
}

/**
 * Looks a candidate word up in compiled rules. Case-sensitive matches win
 * over case-insensitive matches with the same trigger. Returns the
 * replacement string, or `undefined` when no rule matches.
 *
 * Pure helper exposed for tests; the plugin uses the same precedence inline.
 */
export function findReplacement(
  word: string,
  compiled: CompiledRules,
): string | undefined {
  const cs = compiled.caseSensitive.get(word)
  if (cs !== undefined) return cs
  return compiled.caseInsensitive.get(word.toLowerCase())
}
