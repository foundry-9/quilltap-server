/**
 * Who may read the results of the tools a seat ran this turn: the one place a
 * turn's `ToolWhisperContext` is made, however the turn ends (a reply, tools
 * and no words, or a stream that broke off).
 *
 * @module services/chat-message/tool-whisper-context
 */

import { disguisedVaultTargets } from '@/lib/disguises/vault-privacy'
import type { ChatMetadataBase } from '@/lib/schemas/types'
import type { ToolWhisperContext } from './tool-execution.service'

export async function toolWhisperContextFor(
  chat: { id: string; allowCrossCharacterVaultReads?: boolean | null; participants?: ChatMetadataBase['participants'] },
  callerParticipantId: string,
  userParticipantId: string | null,
): Promise<ToolWhisperContext> {
  return {
    userParticipantId,
    allowCrossCharacterVaultReads: chat.allowCrossCharacterVaultReads === true,
    disguisedVaultTargets: Array.isArray(chat.participants)
      ? await disguisedVaultTargets({ id: chat.id, participants: chat.participants }, callerParticipantId, userParticipantId)
      : null,
  }
}
