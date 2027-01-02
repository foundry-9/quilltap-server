/**
 * The classifier's switch — the Concierge moving a chat to Unmoderated on the
 * chat-level danger classifier's verdict.
 *
 * The classifier job runs in the forked job child, where its writes are
 * buffered and a compare-and-set cannot report whether it landed. So the job
 * records only its telemetry (`ChatsRepository.setDangerClassification`, with
 * the verdict carried alongside), and the decision to move the chat is made
 * here, in the parent, against the chat as it stands now: after the job
 * dispatcher commits the batch (`lib/background-jobs/host/job-dispatcher.ts`),
 * or straight away when the job ran in the parent. The same shape as the
 * refusal ledger's auto-switch. A move that failed there is made by the next
 * scheduled danger scan, from the verdict as it was stored
 * (`lib/background-jobs/scheduled-danger-scan.ts`).
 *
 * @module services/dangerous-content/classifier-switch
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import { getErrorMessage } from '@/lib/error-utils'
import { getRepositories } from '@/lib/repositories/factory'
import type { ChatMetadata } from '@/lib/schemas/types'
import type { ConciergeDangerDetails } from '@/lib/services/concierge-notifications/writer'
import { awaitsClassifierSwitch, getConciergeState } from '@/lib/concierge/chat-override'
import { applyConciergeFlip } from './manual-flip'
import { isJobChild } from '@/lib/process/runtime'

const logger = createServiceLogger('ConciergeClassifierSwitch')

/**
 * What a chat's row keeps of its verdict, for the announcement: the overall
 * score and the names of the categories. Their own scores, the threshold of the
 * time and the classifier's name are not stored, so none is given.
 */
export function storedVerdict(
  chat: Pick<ChatMetadata, 'dangerScore' | 'dangerCategories'>,
): ConciergeDangerDetails | null {
  if (chat.dangerScore == null) return null
  return { score: chat.dangerScore, categories: (chat.dangerCategories ?? []).map(category => ({ category })) }
}

/**
 * Move a chat to Unmoderated on a dangerous verdict, if it is still Moderated
 * and the verdict still stands.
 *
 * Parent process only. Re-reads the chat, so an operator's newer choice
 * (Locked, Unmoderated by hand, or a return to Moderated, which clears the
 * verdict) is left alone, and `applyConciergeFlip`'s compare-and-set closes the
 * gap between that read and the write. Never throws.
 */
export async function maybeSwitchAfterClassification(
  chatId: string,
  verdict: ConciergeDangerDetails | null | undefined,
): Promise<{ switched: boolean }> {
  if (isJobChild()) {
    logger.warn('Classifier switch refused in the job child; the parent decides', { chatId })
    return { switched: false }
  }

  try {
    const chat = await getRepositories().chats.findById(chatId)
    if (!chat) {
      logger.debug('Classifier switch skipped: chat not found', { chatId })
      return { switched: false }
    }
    if (!awaitsClassifierSwitch(chat)) {
      logger.info('Classifier switch skipped: the chat is no longer Moderated, or its verdict was cleared', {
        chatId,
        state: getConciergeState(chat),
        isDangerousChat: chat.isDangerousChat ?? null,
      })
      return { switched: false }
    }

    const result = await applyConciergeFlip(chatId, 'unmoderated', chat, {
      by: 'concierge',
      reason: 'classifier',
      classification: verdict ?? undefined,
    })
    logger.info('Classifier verdict applied', { chatId, switched: result.changed })
    return { switched: result.changed }
  } catch (error) {
    logger.error('Classifier switch failed', { chatId, error: getErrorMessage(error) })
    return { switched: false }
  }
}
