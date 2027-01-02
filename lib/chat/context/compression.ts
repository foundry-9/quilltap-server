/**
 * Context Compression Module
 * Sliding Window Context Compression Feature
 *
 * Provides context compression for long conversations by:
 * 1. Compressing older messages (beyond the sliding window) using a cheap LLM
 * 2. Compressing the system prompt for messages 6+
 * 3. Keeping recent messages in full to preserve conversational continuity
 */

import { transcriptLineLabel, type SpeakerNames } from '@/lib/chat/speaker-names'
import { Provider, ConnectionProfile } from '@/lib/schemas/types'
import { ContextCompressionSettings } from '@/lib/schemas/settings.types'
import type { ResolvedConciergePolicy } from '@/lib/concierge/resolver'
import { CheapLLMSelection } from '@/lib/llm/cheap-llm'
import {
  compressConversationHistory,
  compressSystemPrompt,
  type ChatMessage,
  type CompressionResult,
  type UncensoredFallbackOptions,
  type CheapLLMLatencyClass,
} from '@/lib/memory/cheap-llm-tasks'
import { logger } from '@/lib/logger'
import { toError } from '@/lib/error-utils'
import { sha256OfString } from '@/lib/utils/sha256'
import { publicErrorMessage } from '@/lib/public-error-text'

/**
 * Options for context compression
 */
export interface ContextCompressionOptions {
  /** Whether compression is enabled */
  enabled: boolean
  /** Number of recent messages to keep in full (sliding window size) */
  windowSize: number
  /** Target token count for compressed conversation history */
  compressionTargetTokens: number
  /** Target token count for compressed system prompt */
  systemPromptTargetTokens: number
  /** Cheap LLM selection for compression */
  selection: CheapLLMSelection
  /** User ID for API access */
  userId: string
  /** Chat ID for LLM call logging */
  chatId?: string
  /** Whom the summary is for, in the compression prompt: every name the seat goes by (`seatNamesLabel`). */
  characterName: string
  /**
   * The names of the chat's seats (`loadSpeakerNames`). Each line is labelled with
   * its own speaker's, as it was when the line was spoken (#1587).
   */
  speakerNames: SpeakerNames
  /** User character name for compression prompt */
  userName: string
  /** The chat's Concierge policy, for uncensored fallback */
  conciergePolicy?: ResolvedConciergePolicy
  /** Available connection profiles for uncensored fallback */
  availableProfiles?: ConnectionProfile[]
  /**
   * Whether a human is waiting on this compression.
   *
   * `background` (the default) is the pre-computation the finalizer kicks off
   * after a turn: nobody is watching, and a generous budget costs nothing but
   * a slow pass — while a tight one permanently loses it, because there is no
   * downstream retry and the turn simply goes out uncompressed. `interactive`
   * is the synchronous fallback on a cache miss, where the whole budget is
   * latency the operator sits through. See bug 107.
   */
  latency?: CheapLLMLatencyClass
}

/**
 * Result of context compression
 */
export interface ContextCompressionResult {
  /** Whether compression was applied */
  compressionApplied: boolean
  /** Compressed conversation history (if applied) */
  compressedHistory?: string
  /** Compressed system prompt (if applied) */
  compressedSystemPrompt?: string
  /** Details about the compression */
  compressionDetails?: {
    /** Original number of messages */
    originalMessageCount: number
    /** Number of messages that were compressed */
    compressedMessageCount: number
    /** Number of messages kept in full (window) */
    windowMessageCount: number
    /** Token estimate of original history */
    originalHistoryTokens: number
    /** Token estimate of compressed history */
    compressedHistoryTokens: number
    /** Token estimate of original system prompt */
    originalSystemPromptTokens: number
    /** Token estimate of compressed system prompt */
    compressedSystemPromptTokens: number
    /** Total token savings */
    totalSavings: number
  }
  /** Errors that occurred during compression (non-fatal) */
  warnings: string[]
}

/**
 * Messages to compress - simplified format
 */
export type CompressibleMessage = Pick<ChatMessage, 'role' | 'content' | 'participantId' | 'createdAt' | 'speaker'> & {
  /**
   * The whole text of a tool result that `content` holds cut short because of its
   * age. Only {@link coveredDigestOf} reads it: growing old is not a change.
   */
  unelidedContent?: string
  /** A Staff line that a fresher copy replaces (`isSnapshotRow`); {@link coverageOf} looks past it. */
  isSnapshot?: boolean
}

/** A stored summary that a turn may use. */
export interface UsableCompression {
  result: ContextCompressionResult
  /** How many lines of the seat's conversation as it stands it covers: the window is every line after them. */
  coveredCount: number
}

/** Which lines a summary was made from, kept beside it. */
export interface CompressionCoverage {
  /** How many lines from the start it covers, snapshots not counted. */
  coveredCount: number
  /** {@link coveredDigestOf} those lines. */
  coveredDigest: string
}

const lastingLines = (messages: readonly CompressibleMessage[]) => messages.filter(m => !m.isSnapshot)

/**
 * A fingerprint of the first `count` lines, snapshots not counted: the role, the seat
 * and the text of each. The seat is part of it because the summarising model is given
 * each line under its speaker's name, and a re-attribution changes only the seat. The
 * name itself is not: a speaker's new name alone does not cost a new summary.
 */
export function coveredDigestOf(messages: readonly CompressibleMessage[], count: number): string {
  return sha256OfString(JSON.stringify(
    lastingLines(messages).slice(0, count).map(m => [m.role, m.participantId ?? null, m.unelidedContent ?? m.content]),
  ))
}

/** What a summary of `messages` covers when the last `windowSize` of them stay word for word. */
export function coverageOf(messages: readonly CompressibleMessage[], windowSize: number): CompressionCoverage {
  const coveredCount = lastingLines(messages.slice(0, Math.max(0, messages.length - windowSize))).length
  return { coveredCount, coveredDigest: coveredDigestOf(messages, coveredCount) }
}

/**
 * Where the lines a summary covers end in `messages` as they stand now, or null when
 * they do not read as they did, or when nothing would follow them. A snapshot that
 * stood between the covered lines and the window counts as after them, so it is sent
 * beside the summary rather than lost.
 */
export function endOfCovered(
  messages: readonly CompressibleMessage[],
  { coveredCount, coveredDigest }: Partial<CompressionCoverage>,
): number | null {
  if (!coveredCount || !coveredDigest) return null
  let end = 0
  for (let found = 0; found < coveredCount; end++) {
    if (end >= messages.length) return null
    if (!messages[end].isSnapshot) found++
  }
  if (end >= messages.length || coveredDigestOf(messages, coveredCount) !== coveredDigest) return null
  return end
}

/**
 * Determines if budget-driven compression should be applied.
 *
 * Compression triggers when the total estimated prompt tokens exceed
 * the model's max_available budget (maxContext - 2 * maxTokens).
 *
 * @param totalEstimatedTokens - Estimated total tokens for the full prompt
 * @param maxAvailable - The maximum available token budget
 * @param settings - Compression settings (checked for enabled flag)
 * @param bypassCompression - Whether to bypass compression (e.g., requestFullContext flag)
 * @returns Whether budget-driven compression should be applied
 */
export function shouldApplyBudgetCompression(
  totalEstimatedTokens: number,
  maxAvailable: number,
  settings: ContextCompressionSettings,
  bypassCompression: boolean
): boolean {
  if (!settings.enabled) {
    return false
  }

  if (bypassCompression) {
    return false
  }

  return totalEstimatedTokens > maxAvailable
}

/**
 * Splits messages into those to compress and those to keep in full (window)
 *
 * @param messages - All messages in the conversation
 * @param windowSize - Number of recent messages to keep in full
 * @returns Object containing messages to compress and messages to keep
 */
export function splitMessagesForCompression(
  messages: CompressibleMessage[],
  windowSize: number
): {
  messagesToCompress: CompressibleMessage[]
  windowMessages: CompressibleMessage[]
} {
  if (messages.length <= windowSize) {
    // Nothing to compress
    return {
      messagesToCompress: [],
      windowMessages: messages,
    }
  }

  // Keep the last N messages in the window (full context)
  const windowMessages = messages.slice(-windowSize)
  // Compress everything before the window
  const messagesToCompress = messages.slice(0, messages.length - windowSize)

  return {
    messagesToCompress,
    windowMessages,
  }
}

/**
 * Applies context compression to conversation history and system prompt
 *
 * @param messages - All messages in the conversation (excluding system prompt)
 * @param systemPrompt - The full system prompt
 * @param options - Compression options
 * @returns Compression result with compressed content or original if compression failed
 */
export async function applyContextCompression(
  messages: CompressibleMessage[],
  systemPrompt: string,
  options: ContextCompressionOptions
): Promise<ContextCompressionResult> {
  const warnings: string[] = []

  logger.info('[ContextCompression] Applying context compression', {
    context: 'context-compression',
    messageCount: messages.length,
    windowSize: options.windowSize,
    characterName: options.characterName,
    userName: options.userName,
  })

  // Split messages into those to compress and those to keep
  const { messagesToCompress, windowMessages } = splitMessagesForCompression(
    messages,
    options.windowSize
  )

  // If nothing to compress, return early
  if (messagesToCompress.length === 0) {
    return {
      compressionApplied: false,
      warnings: ['No messages to compress (all within window size)'],
    }
  }

  // Convert to ChatMessage format for the compression function
  const chatMessages: Array<ChatMessage & { speaker: string }> = messagesToCompress.map(m => ({
    role: m.role,
    content: m.content,
    speaker: transcriptLineLabel(m, options.speakerNames),
  }))

  // Build uncensored fallback options if a Concierge policy is provided
  const uncensoredFallback: UncensoredFallbackOptions | undefined =
    options.conciergePolicy && options.availableProfiles
      ? { conciergePolicy: options.conciergePolicy, availableProfiles: options.availableProfiles }
      : undefined

  let compressedHistory: string | undefined
  let historyCompressionResult: CompressionResult | undefined

  // Compress conversation history
  try {
    const historyResult = await compressConversationHistory(
      chatMessages,
      options.characterName,
      options.userName,
      options.compressionTargetTokens,
      options.selection,
      options.userId,
      uncensoredFallback,
      options.chatId,
      options.latency
    )

    if (historyResult.success && historyResult.result) {
      compressedHistory = historyResult.result.compressedText
      historyCompressionResult = historyResult.result

      logger.info('[ContextCompression] Conversation history compressed successfully', {
        context: 'context-compression',
        originalTokens: historyResult.result.originalTokens,
        compressedTokens: historyResult.result.compressedTokens,
        savings: historyResult.result.originalTokens - historyResult.result.compressedTokens,
      })
    } else {
      warnings.push(`Failed to compress conversation history: ${historyResult.error}`)
      logger.warn('[ContextCompression] Failed to compress conversation history', {
        context: 'context-compression',
        error: historyResult.error,
      })
    }
  } catch (error) {
    warnings.push(`Error during conversation compression: ${publicErrorMessage(error)}`)
    logger.error('[ContextCompression] Error compressing conversation history', {
      context: 'context-compression',
    }, toError(error))
  }

  // System prompt compression is disabled — always use fresh per-character prompt
  // Each character has their own identity and it must not be compressed away
  const compressedSystemPrompt: string | undefined = undefined
  const systemPromptCompressionResult: CompressionResult | undefined = undefined

  // Calculate compression details
  const compressionApplied = !!compressedHistory

  if (compressionApplied) {
    const originalHistoryTokens = historyCompressionResult?.originalTokens ?? 0
    const compressedHistoryTokens = historyCompressionResult?.compressedTokens ?? 0
    // System prompt compression is disabled, so these are always 0
    const originalSystemPromptTokens = 0
    const compressedSystemPromptTokens = 0

    const historySavings = originalHistoryTokens - compressedHistoryTokens
    const systemPromptSavings = 0
    const totalSavings = historySavings + systemPromptSavings

    logger.info('[ContextCompression] Compression complete', {
      context: 'context-compression',
      compressionApplied: true,
      messagesCompressed: messagesToCompress.length,
      windowMessages: windowMessages.length,
      historySavings,
      systemPromptSavings,
      totalSavings,
    })

    return {
      compressionApplied: true,
      compressedHistory,
      compressedSystemPrompt,
      compressionDetails: {
        originalMessageCount: messages.length,
        compressedMessageCount: messagesToCompress.length,
        windowMessageCount: windowMessages.length,
        originalHistoryTokens,
        compressedHistoryTokens,
        originalSystemPromptTokens,
        compressedSystemPromptTokens,
        totalSavings,
      },
      warnings,
    }
  }

  // Neither succeeded - return without compression applied
  return {
    compressionApplied: false,
    warnings,
  }
}

/**
 * Builds the compressed-history system block.
 *
 * Emitted as a *separate* system message after the persona prompt and identity
 * reinforcement so the persona prompt's bytes stay stable across turns. Earlier
 * versions concatenated this onto the persona prompt, which rehashed the
 * cacheable system prefix every time the rolling summary refreshed and
 * destroyed cache hit rates on Friday-style characters where compression
 * actually fires.
 *
 * @param compressedHistory - The compressed conversation history (undefined when no compression)
 * @returns The wrapped compressed-history block, or null when there's nothing to emit
 */
export function buildCompressedHistoryBlock(
  compressedHistory: string | undefined,
): string | null {
  if (!compressedHistory) {
    return null
  }

  return `## Conversation Context (Compressed Summary of Earlier Messages)

The following is a summary of the earlier conversation. Recent messages follow this summary.

${compressedHistory}`
}
