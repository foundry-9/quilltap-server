/** A profile's token usage in words: the cache is mentioned only when it was used. */

import type { UsageTally } from '@/lib/llm/profile-usage'
import { usageBreakdown } from '@/lib/ui/profiles/usage-copy'

const tally = (over: Partial<UsageTally> = {}) => ({ promptTokens: 1200, completionTokens: 34, cacheReadTokens: 0, cacheWriteTokens: 0, ...over }) as UsageTally

it('says what went in and out', () => {
  expect(usageBreakdown(tally())).toBe(`${(1200).toLocaleString()} in, 34 out`)
})

it('adds each side of the cache that was used', () => {
  expect(usageBreakdown(tally({ cacheReadTokens: 5 }))).toMatch(/, 34 out, 5 read from cache$/)
  expect(usageBreakdown(tally({ cacheWriteTokens: 6 }))).toMatch(/, 34 out, 6 written to cache$/)
  expect(usageBreakdown(tally({ cacheReadTokens: 5, cacheWriteTokens: 6 }))).toMatch(/5 read from cache, 6 written to cache$/)
})
