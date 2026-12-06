/**
 * The memory recap summariser: a character's tiered memories as a short
 * first-person recollection at the start of a conversation. Moved unchanged
 * from the retired `cheap-llm-tasks/memory-tasks.ts` (memory refactor Phase D).
 *
 * @module memory/recall/recap-summary
 */

import type { LLMMessage } from '@/lib/llm/base'
import type { CheapLLMSelection } from '@/lib/llm/cheap-llm'
import { executeCheapLLMTask } from '../cheap-llm-tasks/core-execution'
import type { CheapLLMTaskResult, UncensoredFallbackOptions } from '../cheap-llm-tasks/types'

const MEMORY_RECAP_PROMPT = `You are summarizing a character's memories to help them recall what they know at the start of a conversation.

You will receive memories organized by importance (high, medium, low), each with a relative age label and the date and time it happened. You may also receive a list of settled facts the character already knows well.

Write a concise first-person narrative summary (from the character's perspective, using "I") of what the character remembers. Focus on:
- Key relationships and what the character knows about other people
- Important events and emotional moments
- Ongoing situations or unresolved threads
- Recent interactions and their significance

Keep the summary under 500 words. Use natural language, not bullet points. Write as a stream of consciousness — what's top of mind, what lingers, what matters. More recent and higher-importance memories should be given more weight.

Memories can disagree, and the summary must not pass on a situation that has already ended:
- Put the memories in order by their dates. When a later memory shows that something changed — a secret was told, a plan was carried out, a question was settled — describe only how things stand now.
- People do not un-learn news. If any memory or settled fact says someone was told something, or found it out, a memory saying they do not know it is out of date, whatever its date. Leave it out.
- The settled facts are true. Never contradict them. Do not retell them either: the character already has them. Use them only to check the memories.

If there are no memories, respond with exactly: NO_MEMORIES`

/** One memory line in the recap prompt. */
export interface RecapMemoryLine {
  summary: string
  /** Relative age ("today", "last week"). */
  age: string
  /** Absolute `YYYY-MM-DD[ HH:MM]` on the memory calendar; null for a row with no event date. */
  when?: string | null
}

/** `- [today · 2026-12-04 22:48] summary` (the date only when there is one). */
function formatRecapLine(m: RecapMemoryLine): string {
  const when = m.when ? ` · ${m.when}` : ''
  return `- [${m.age}${when}] ${m.summary}`
}

/**
 * Summarizes a character's tiered memories into a narrative recap.
 * Sent to the cheap LLM so the character has a sense of "what I remember"
 * at the start of a conversation.
 *
 * @param characterName - The character's name (for prompt context)
 * @param tieredMemories - Memories grouped by importance tier with age labels
 * @param selection - Cheap LLM selection to use
 * @param userId - User ID for API key access
 * @param chatId - Optional chat ID for logging
 * @returns Summarized memory recap text
 */
export async function summarizeMemoryRecap(
  characterName: string,
  tieredMemories: {
    high: RecapMemoryLine[]
    medium: RecapMemoryLine[]
    low: RecapMemoryLine[]
    /**
     * Settled facts — the rows the frozen archive already gives the character
     * in their own words. Not retold; sent so the narrative can be checked
     * against them (a stale "does not know" beside the telling it predates).
     */
    settled?: RecapMemoryLine[]
  },
  selection: CheapLLMSelection,
  userId: string,
  chatId?: string,
  uncensoredFallback?: UncensoredFallbackOptions,
  characterId?: string
): Promise<CheapLLMTaskResult<string>> {
  const totalCount = tieredMemories.high.length + tieredMemories.medium.length + tieredMemories.low.length
  if (totalCount === 0) {
    return { success: true, result: '' }
  }

  const formatTier = (label: string, memories: RecapMemoryLine[]) => {
    if (memories.length === 0) return ''
    return `### ${label} Importance\n${memories.map(formatRecapLine).join('\n')}`
  }

  const memoriesText = [
    formatTier('High', tieredMemories.high),
    formatTier('Medium', tieredMemories.medium),
    formatTier('Low', tieredMemories.low),
  ].filter(Boolean).join('\n\n')

  const settled = tieredMemories.settled ?? []
  const settledText = settled.length > 0
    ? `\n\n## Settled Facts (already known — check against these, do not retell)\n${settled.map(formatRecapLine).join('\n')}`
    : ''

  const messages: LLMMessage[] = [
    {
      role: 'system',
      content: MEMORY_RECAP_PROMPT,
    },
    {
      role: 'user',
      content: `Character: ${characterName}\n\n## Memories\n${memoriesText}${settledText}`,
    },
  ]

  return executeCheapLLMTask(
    selection,
    messages,
    userId,
    (content: string): string => {
      const trimmed = content.trim()
      if (trimmed === 'NO_MEMORIES') return ''
      return trimmed
    },
    'memory-recap-summarization',
    chatId,
    undefined,
    uncensoredFallback,
    undefined,
    characterId,
    // The recap is assembled inline while a visible turn waits on
    // "Recalling…", and it is optional context — losing it costs the character
    // some remembered flavour, not the turn. So it takes the tighter of the
    // two budgets and forgoes the retry a background pass would get (bug 107).
    { latency: 'interactive' },
  )
}
