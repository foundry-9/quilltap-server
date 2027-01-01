/**
 * `loadDisguiseLedger` — the one read of `chat_disguise_timeline` for a turn,
 * a job or a request. The outward door calls it; nothing else on a prompt
 * path does (a grep-test holds it).
 *
 * It throws when the ledger cannot be read. An empty ledger says that nobody
 * here is disguised, and whoever is told so shows every wearer by their own
 * name: a real name cannot be taken back, and a turn can be sent again. So no
 * caller answers an empty ledger, or a real name, for a failed read; a
 * grep-test refuses `EMPTY_DISGUISE_LEDGER` in a catch.
 *
 * @module disguises/ledger-loader
 */

import { logger } from '@/lib/logger'
import { getRepositories } from '@/lib/repositories/factory'
import { buildDisguiseLedger, EMPTY_DISGUISE_LEDGER, type DisguiseLedger } from './ledger'

/** @throws RepositoryReadError when the ledger cannot be read; nothing is kept, so the next call reads again */
export async function loadDisguiseLedger(chatId: string | null | undefined): Promise<DisguiseLedger> {
  if (!chatId) return EMPTY_DISGUISE_LEDGER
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
}
