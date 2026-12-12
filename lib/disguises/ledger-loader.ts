/**
 * `loadDisguiseLedger` — the one read of `chat_disguise_timeline` for a turn,
 * a job or a request. The outward door calls it; nothing else on a prompt
 * path does (a grep-test holds it). Never throws: a failed read is logged and
 * answers an empty ledger, which is what a chat with no wearings looks like.
 *
 * @module disguises/ledger-loader
 */

import { logger } from '@/lib/logger'
import { getRepositories } from '@/lib/repositories/factory'
import { buildDisguiseLedger, EMPTY_DISGUISE_LEDGER, type DisguiseLedger } from './ledger'
import { getErrorMessage } from '@/lib/error-utils'

export async function loadDisguiseLedger(chatId: string | null | undefined): Promise<DisguiseLedger> {
  if (!chatId) return EMPTY_DISGUISE_LEDGER
  try {
    const rows = await getRepositories().disguiseTimeline.findByChatId(chatId)
    if (rows.length === 0) return EMPTY_DISGUISE_LEDGER
    const ledger = buildDisguiseLedger(rows)
    logger.debug('Loaded disguise ledger', {
      context: 'disguises',
      chatId,
      rows: rows.length,
      worn: ledger.currentWearings().length,
    })
    return ledger
  } catch (error) {
    logger.warn('Could not read the disguise ledger; reading the chat as undisguised', {
      context: 'disguises',
      chatId,
      error: getErrorMessage(error),
    })
    return EMPTY_DISGUISE_LEDGER
  }
}
