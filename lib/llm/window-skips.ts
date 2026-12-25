/**
 * Window skips: background tasks not sent because their prompt would not fit
 * the model's context window (#772).
 *
 * `sendToProvider` (`lib/memory/cheap-llm-tasks/core-execution.ts`) refuses
 * such a task, and until now a line in the server log was the only trace: the
 * job still finished, memory extraction produced nothing, and the operator had
 * no way to learn the background model was too small for the work.
 *
 * The refusal is made in a domain module, which may not post a chat message
 * itself, and often inside the job child. So it is noted here, and the code
 * that ran the work collects the notes when the work is over
 * (`postWindowSkipNotices`, `lib/services/prospero-notifications/writer.ts`):
 * the job child after each job, the Salon after each stream of turns.
 *
 * @module llm/window-skips
 */

import { processSingleton } from '@/lib/utils/process-singleton'

/** One background task that was not sent for want of room. */
export interface WindowSkip {
  chatId: string
  /** The cheap-LLM task type (`MEMORY_EXTRACTION`, `SUMMARIZATION`, …), when the caller gave one. */
  taskType: string | null
  provider: string
  modelName: string
  connectionProfileId: string | null
  estimatedInputTokens: number
  contextWindow: number
}

/** The most skips held between two collections; older ones are dropped. */
export const MAX_PENDING_WINDOW_SKIPS = 200

const pending = processSingleton('llm.windowSkips.pending', () => [] as WindowSkip[])

/** Note a background task that was not sent. A task tied to no chat has nowhere to be reported, and is not kept. */
export function recordWindowSkip(skip: Omit<WindowSkip, 'chatId'> & { chatId?: string | null }): void {
  if (!skip.chatId) return
  pending.push({ ...skip, chatId: skip.chatId })
  if (pending.length > MAX_PENDING_WINDOW_SKIPS) pending.splice(0, pending.length - MAX_PENDING_WINDOW_SKIPS)
}

/** Whether any skip is waiting to be collected. */
export function hasPendingWindowSkips(): boolean {
  return pending.length > 0
}

/** Take every skip noted since the last call. */
export function drainWindowSkips(): WindowSkip[] {
  return pending.splice(0, pending.length)
}
