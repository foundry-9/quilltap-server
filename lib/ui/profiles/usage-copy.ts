/**
 * How a connection profile's two usage ledgers are worded. Pure; shared by
 * the React and Angular profile cards (5.0 port).
 *
 * @module lib/ui/profiles/usage-copy
 */

import type { UsageTally } from '@/lib/llm/profile-usage'

/** The ledgers' names, in the order they are shown. */
export const LEDGER_LABELS = { chat: 'Chat', automatic: 'Automatic' } as const

/** A ledger's tokens by where they went, for its tooltip. */
export function usageBreakdown(tally: UsageTally): string {
  const parts = [
    `${tally.promptTokens.toLocaleString()} in`,
    `${tally.completionTokens.toLocaleString()} out`,
  ]
  if (tally.cacheReadTokens > 0) parts.push(`${tally.cacheReadTokens.toLocaleString()} read from cache`)
  if (tally.cacheWriteTokens > 0) parts.push(`${tally.cacheWriteTokens.toLocaleString()} written to cache`)
  return parts.join(', ')
}
