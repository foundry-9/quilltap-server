'use client'

/**
 * useTextReplacementRules
 *
 * Renderer-side hook that fetches the global text-replacement rule list and
 * compiles it into two O(1) lookup maps used by the Lexical
 * `TextReplacementPlugin`:
 *
 * - `caseSensitive` — keyed by exact `fromText`
 * - `caseInsensitive` — keyed by `fromText.toLowerCase()`
 *
 * The plugin checks case-sensitive first, then falls back to case-insensitive.
 * Empty/loading states resolve to `compiled.empty === true` so the plugin can
 * short-circuit without doing any work.
 *
 * @module lib/text-replacement/useTextReplacementRules
 */

import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'

import type { TextReplacementRule } from '@/lib/schemas/text-replacement.types'
import { EMPTY_COMPILED, compileRules, type CompiledRules } from './rules'

// The compile and lookup helpers live in `./rules`, where the Angular editor
// can import them without React; they are re-exported for this module's callers.
export { compileRules, findReplacement, type CompiledRules } from './rules'

interface ListResponse {
  rules?: TextReplacementRule[]
  count?: number
}

export function useTextReplacementRules(): {
  rules: TextReplacementRule[] | undefined
  compiled: CompiledRules
  isLoading: boolean
  error: unknown
  mutate: () => Promise<unknown>
} {
  const { data, error, isLoading, refetch } = useQuery({
    queryKey: queryKeys.settings.textReplacements,
    queryFn: ({ signal }) => apiFetch<ListResponse>('/api/v1/settings/text-replacements', { signal }),
  })

  const rules = data?.rules

  const compiled = useMemo<CompiledRules>(
    () => (rules ? compileRules(rules) : EMPTY_COMPILED),
    [rules],
  )

  // `mutate` is preserved as the public revalidation handle; it now refetches
  // the query (consumers call it after editing rules to pick up the new list).
  return { rules, compiled, isLoading, error, mutate: refetch }
}
