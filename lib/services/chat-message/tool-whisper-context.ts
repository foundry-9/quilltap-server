/**
 * Who may read the results of the tools a seat ran this turn: the one place a
 * turn's `ToolWhisperContext` is made, however the turn ends (a reply, tools
 * and no words, or a stream that broke off).
 *
 * @module services/chat-message/tool-whisper-context
 */

import { isUnreadableError } from '@/lib/database/repository-errors'
import { disguisedVaultTargets } from '@/lib/disguises/vault-privacy'
import { getErrorMessage } from '@/lib/error-utils'
import { logger } from '@/lib/logger'
import type { ChatMetadataBase } from '@/lib/schemas/types'
import type { ToolWhisperContext } from './tool-execution.service'

/**
 * It is asked when the reply is written or broken off and the tools have run,
 * so a ledger that cannot be read does not cost them: the results of a vault
 * read then go to the calling seat and the operator alone, the narrowest
 * audience there is, whether or not the seat is disguised.
 */
export async function toolWhisperContextFor(
  chat: { id: string; allowCrossCharacterVaultReads?: boolean | null; participants?: ChatMetadataBase['participants'] },
  callerParticipantId: string,
  userParticipantId: string | null,
): Promise<ToolWhisperContext> {
  const ownAudience = async (): Promise<string[] | null> => {
    if (!Array.isArray(chat.participants)) return null
    try {
      return await disguisedVaultTargets({ id: chat.id, participants: chat.participants }, callerParticipantId, userParticipantId)
    } catch (error) {
      if (!isUnreadableError(error)) throw error
      logger.warn('[Disguises] Could not read the ledger; what a seat read in its vault stays with it and the operator', {
        context: 'disguises', chatId: chat.id, callerParticipantId, error: getErrorMessage(error),
      })
      return [callerParticipantId, ...(userParticipantId && userParticipantId !== callerParticipantId ? [userParticipantId] : [])]
    }
  }
  return {
    userParticipantId,
    allowCrossCharacterVaultReads: chat.allowCrossCharacterVaultReads === true,
    disguisedVaultTargets: await ownAudience(),
  }
}
