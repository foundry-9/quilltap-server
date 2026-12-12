/**
 * Prompt-cache usage: the one subtraction.
 *
 * Providers that cache a prompt prefix count the cached tokens inside
 * `prompt_tokens` (and so inside `total_tokens`) and report them again on
 * the side. Quilltap's rule is that `promptTokens` and `totalTokens` EXCLUDE
 * cache reads, so cached input never counts against a token budget or a
 * cost; `cacheUsage` still carries the reads (and any cache writes) for
 * display. Every provider applies the rule through {@link normalizeCacheUsage}.
 *
 * Pure arithmetic; nothing here imports a third-party package.
 *
 * @module @quilltap/plugin-sdk/runtime/providers/cache-usage
 */

import type { CacheUsage, TokenUsage } from '@quilltap/plugin-sdk';

/** The counts a provider reported, in its own terms. */
export interface CacheUsageCounts {
  /** Prompt tokens as the provider counted them, cache reads included. */
  prompt?: number | null;
  /** Completion tokens. */
  completion?: number | null;
  /** Total tokens as the provider counted them, cache reads included. */
  total?: number | null;
  /** Prompt tokens read from the cache. Zero, a negative or no number means none. */
  cacheReads?: number | null;
  /** Prompt tokens written to the cache. Zero, a negative or no number means none. */
  cacheWrites?: number | null;
}

/** Quilltap's usage, and the cache usage when the request touched the cache. */
export interface NormalizedCacheUsage {
  usage: TokenUsage;
  cacheUsage?: CacheUsage;
}

function count(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/**
 * Quilltap's usage from a provider's counts: prompt and total less the cache
 * reads (never below zero), and `cacheUsage` only when there were reads or
 * writes.
 *
 * @param counts - The provider's counts
 * @returns `usage`, and `cacheUsage` when the cache was read or written
 */
export function normalizeCacheUsage(counts: CacheUsageCounts): NormalizedCacheUsage {
  const reads = Math.max(0, count(counts.cacheReads));
  const writes = Math.max(0, count(counts.cacheWrites));
  const usage: TokenUsage = {
    promptTokens: Math.max(0, count(counts.prompt) - reads),
    completionTokens: count(counts.completion),
    totalTokens: Math.max(0, count(counts.total) - reads),
  };
  if (reads <= 0 && writes <= 0) return { usage };
  return {
    usage,
    cacheUsage: {
      ...(reads > 0 ? { cacheReadInputTokens: reads, cachedTokens: reads } : {}),
      ...(writes > 0 ? { cacheCreationInputTokens: writes } : {}),
    },
  };
}
