/**
 * Read a provider's chunk stream to its end, as one answer.
 *
 * A caller that wants the whole answer still does better to stream it: a plain
 * request can only be bounded by total time, which cuts off a long answer that
 * is still arriving, while a stream can be judged by silence. This is that
 * read, once: the stall watchdog between chunks, a ceiling for a stream that
 * never ends, and the figures a non-streaming call would have returned.
 *
 * Used by background cheap-LLM attempts
 * (`lib/memory/cheap-llm-tasks/core-execution.ts`) and by
 * `sendLoggedLLMMessage` (`lib/llm/logged-send.ts`).
 *
 * @module lib/llm/collect-stream
 */

import { logger } from '@/lib/logger'
import type { LLMResponse, StreamChunk } from '@/lib/llm/base'
import { extractFinishReason } from '@/lib/llm/extract-finish-reason'
import { normalizeContentBlockFormat } from '@/lib/llm/message-formatter'
import { withStallWatchdog } from '@/lib/llm/stream-watchdog'

/** How long the read may wait, and for what. */
export interface CollectStreamBudget {
  /** The wait for the first chunk. */
  firstChunkTimeoutMs: number
  /** The longest gap between chunks after it. */
  idleTimeoutMs: number
  /** The most the whole read may take while chunks keep coming. */
  ceilingMs: number
}

export interface CollectStreamOptions {
  budget: CollectStreamBudget
  /** Tag on this read's log lines, e.g. `CheapLLM`. */
  label: string
  /** The watchdog's `context` log field, e.g. `cheap-llm`. */
  watchdogContext: string
  provider?: string
  model: string
  /** Extra fields for every log line. */
  logContext?: Record<string, unknown>
  /** The error to throw when the stream is still sending at the ceiling. */
  onCeiling: (ceilingMs: number) => Error
}

/** What the stream added up to. */
export type CollectedAnswer = Pick<LLMResponse, 'content' | 'finishReason' | 'raw'> &
  Partial<Pick<LLMResponse, 'usage' | 'cacheUsage' | 'attachmentResults'>> & {
    /** Whether the provider sent its final (`done`) chunk. */
    ended: boolean
    /** The provider-shape usage object, when a chunk carried one. */
    rawProviderUsage?: Record<string, unknown> | null
  }

/**
 * Read `source` to its end under the stall watchdog.
 *
 * Throws `LLMStreamStalledError` when the provider goes quiet, and the
 * `onCeiling` error when it is still sending at the ceiling. Either way the
 * watchdog asks the provider's stream to close. `ended` is false when the
 * stream stopped without a final chunk. `raw` is that chunk's raw response,
 * which a provider need not send.
 */
export async function collectLLMStream(
  source: AsyncIterable<StreamChunk>,
  options: CollectStreamOptions
): Promise<CollectedAnswer> {
  const { budget, label, provider, model } = options
  const context = { ...options.logContext, provider, model }
  const startedAt = Date.now()
  let content = ''
  let chunks = 0
  let usage: CollectedAnswer['usage']
  let cacheUsage: CollectedAnswer['cacheUsage']
  let rawProviderUsage: CollectedAnswer['rawProviderUsage']
  let attachmentResults: CollectedAnswer['attachmentResults']
  let raw: unknown
  let ended = false
  let finishReason: string | null = null

  for await (const chunk of withStallWatchdog(source, {
    firstChunkTimeoutMs: budget.firstChunkTimeoutMs,
    idleTimeoutMs: budget.idleTimeoutMs,
    provider,
    modelName: model,
    logContext: { ...options.logContext, context: options.watchdogContext },
  })) {
    chunks++
    if (chunk.content) content += normalizeContentBlockFormat(chunk.content)
    if (chunk.usage) usage = chunk.usage
    if (chunk.cacheUsage) cacheUsage = chunk.cacheUsage
    if (chunk.rawProviderUsage) rawProviderUsage = chunk.rawProviderUsage
    if (chunk.attachmentResults) attachmentResults = chunk.attachmentResults
    if (chunk.done) {
      ended = true
      raw = chunk.rawResponse
      finishReason = extractFinishReason(raw)
    }

    const elapsedMs = Date.now() - startedAt
    if (!chunk.done && elapsedMs > budget.ceilingMs) {
      logger.warn(`[${label}] Stream still sending at its ceiling; abandoning it`, {
        ...context,
        ceilingMs: budget.ceilingMs,
        elapsedMs,
        chunks,
        contentLength: content.length,
      })
      throw options.onCeiling(budget.ceilingMs)
    }
  }

  logger.debug(`[${label}] Stream read to its end`, {
    ...context,
    chunks,
    contentLength: content.length,
    ended,
    finishReason,
    attachmentsFailed: attachmentResults?.failed.length,
    elapsedMs: Date.now() - startedAt,
  })
  return { content, finishReason, usage, cacheUsage, rawProviderUsage, attachmentResults, raw, ended }
}
