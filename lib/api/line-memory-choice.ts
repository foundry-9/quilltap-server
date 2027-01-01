/**
 * What a request to delete or regenerate a line says becomes of the memories:
 * the one reading of `memoryAction`, `skipConfirmation` and `warnedOf`.
 *
 *  - `memoryAction` alone is a choice saved earlier. Whether the person who
 *    saved it was told that it covers the whole turn is looked up here, in the
 *    stored settings, never taken from the request: a page's copy can be old.
 *  - `skipConfirmation=true` says that the person was asked about this line,
 *    and `warnedOf` how many memories of other lines they were shown.
 *
 * What is done with the choice is `askAboutLine`'s to say
 * (`lib/services/chat-message/message-edit-impact.ts`).
 *
 * @module lib/api/line-memory-choice
 */

import { requestUrl } from '@/lib/api/request-url'
import { badRequest, serverError, successResponse, validationError, type ApiResponse } from '@/lib/api/responses'
import type { MessageDeleteConfirmationResponse } from '@/lib/api/contract/responses/messages'
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'
import { toError } from '@/lib/error-utils'
import { getInstanceSettings } from '@/lib/instance-settings'
import { InvalidSettingError } from '@/lib/instance-settings/errors'
import { logger } from '@/lib/logger'
import { MemoryCascadeActionEnum, type MemoryCascadeAction } from '@/lib/schemas/settings.types'
import type { ChatMetadata, MessageEvent } from '@/lib/schemas/types'
import { askAboutLine, type LineMemoryChoice } from '@/lib/services/chat-message/message-edit-impact'
import type { RegenerateSwipeOptions } from '@/lib/services/chat-message/regenerate-swipe.service'
import { actionFor, removesMemories, savedCascadeChoice, type LineAct } from '@/lib/settings/memory-cascade'

/**
 * @throws when the saved choice cannot be read. A damaged one covers nothing,
 *   so the person is asked.
 */
export async function readLineMemoryChoice(
  req: Request,
  act: LineAct,
): Promise<{ ok: true; choice: LineMemoryChoice } | { ok: false; response: ApiResponse }> {
  const { searchParams } = requestUrl(req)
  const rawAction = searchParams.get('memoryAction')
  const parsed = rawAction === null ? null : MemoryCascadeActionEnum.safeParse(rawAction)
  if (parsed && !parsed.success) return { ok: false, response: validationError(parsed.error) }
  const rawWarnedOf = searchParams.get('warnedOf')
  if (rawWarnedOf !== null && !/^\d{1,9}$/.test(rawWarnedOf)) {
    return { ok: false, response: badRequest('warnedOf must be a whole number') }
  }
  const memoryAction = parsed?.data ?? null
  const asked = searchParams.get('skipConfirmation') === 'true'
  return {
    ok: true,
    choice: {
      memoryAction,
      asked,
      warnedOf: rawWarnedOf === null ? null : Number(rawWarnedOf),
      coversTurn: !asked && removesMemories(memoryAction) && (await savedToCoverTheTurn(act, memoryAction)),
    },
  }
}

/**
 * Judge a line, and delete it, with reads that throw: a line, a memory or a
 * profile that cannot be read is an error, never "there is none".
 */
export function judgeStrictly<T>(judge: () => Promise<T>): Promise<T> {
  return withStrictRepositoryFailures(judge)
}

/** Whether this very choice is the saved one, and was saved by a person told that it covers the whole turn. */
async function savedToCoverTheTurn(act: LineAct, memoryAction: MemoryCascadeAction): Promise<boolean> {
  try {
    const { memoryCascadePreferences } = await getInstanceSettings({ require: ['memoryCascadePreferences'] })
    const saved = savedCascadeChoice(act, memoryCascadePreferences)
    logger.debug('[LineMemoryChoice] Looked up the saved choice for a line\'s memories', { act, memoryAction, ...saved })
    return saved.coversTurn && saved.action === actionFor(act, memoryAction)
  } catch (error) {
    if (!(error instanceof InvalidSettingError)) throw error
    logger.warn('[LineMemoryChoice] The saved choice for a line\'s memories is damaged; the person is asked', { act, setting: error.key })
    return false
  }
}

/**
 * What becomes of the memories of a line about to be regenerated, or the answer
 * to send instead: the question, a refusal, or a failure. Nothing has been
 * generated then. Both ways to regenerate (the swipe and "Try uncensored") ask
 * here, before they open a run.
 */
export async function settleBeforeRegenerate(
  req: Request,
  chat: ChatMetadata,
  messages: MessageEvent[],
  target: MessageEvent,
): Promise<{ ok: true; memories: RegenerateSwipeOptions['memories'] } | { ok: false; response: ApiResponse }> {
  try {
    const read = await readLineMemoryChoice(req, 'regenerate')
    if (!read.ok) return read
    const { memoryAction, asked } = read.choice
    const { question, othersToTake } = await judgeStrictly(() =>
      askAboutLine('regenerate', chat, messages, target, read.choice))
    if (question) return { ok: false, response: successResponse<MessageDeleteConfirmationResponse>(question) }
    // With no choice and no memories there was nothing to ask: the new line is read.
    const keep = memoryAction === 'KEEP_MEMORIES' || (asked && !removesMemories(memoryAction))
    return { ok: true, memories: keep ? 'keep' : { othersToTake } }
  } catch (error) {
    logger.error('[LineMemoryChoice] The memories of a line to regenerate could not be judged; nothing was regenerated', {
      chatId: chat.id, messageId: target.id,
    }, toError(error))
    return { ok: false, response: serverError('The memories of this turn could not be read, so nothing was regenerated') }
  }
}
