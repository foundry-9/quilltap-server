/**
 * The disguise names a memory may call its subject by.
 *
 * Extraction tells a holder who is in on a disguise about its wearer as
 * "P (W in disguise)", and the model writes the memory as "P slipped the
 * key…". Admission's name-presence check must count P as naming W, or the
 * memory collapses to the holder. Only the disguises the holder knew of
 * count: to a holder not in on it, P was never W.
 *
 * Reads only; never throws (a failed read answers no names).
 *
 * @module disguises/memory-names
 */

import { logger } from '@/lib/logger'
import { seatViewer } from '@/lib/characters/outward'
import { loadDisguiseLedger } from './ledger-loader'

/**
 * Every name and alias of every disguise the wearer's seat(s) in this chat
 * wore that one of the holder's seats is in on. Empty when nothing was worn,
 * the holder has no seat, or the ledger cannot be read.
 */
export async function disguiseNamesKnownTo(
  chat: { id: string; participants: ReadonlyArray<{ id: string; characterId?: string | null }> },
  wearerCharacterId: string,
  holderCharacterId: string,
): Promise<string[]> {
  const wearerSeats = chat.participants.filter(p => p.characterId === wearerCharacterId).map(p => p.id)
  const holderSeats = chat.participants.filter(p => p.characterId === holderCharacterId).map(p => p.id)
  if (wearerSeats.length === 0 || holderSeats.length === 0) return []
  try {
    const ledger = await loadDisguiseLedger(chat.id)
    if (ledger.isEmpty) return []
    const names = new Set<string>()
    for (const seat of wearerSeats) {
      for (const wearing of ledger.wearingsOf(seat)) {
        if (!holderSeats.some(h => ledger.knows(wearing, seatViewer(h)))) continue
        const snapshots = [wearing.snapshot, ...wearing.rows.map(r => r.snapshot)]
        for (const snapshot of snapshots) {
          if (!snapshot) continue
          if (snapshot.name) names.add(snapshot.name)
          for (const alias of snapshot.aliases ?? []) names.add(alias)
        }
      }
    }
    if (names.size > 0) {
      logger.debug('[Disguises] Disguise names a holder may call the wearer by', {
        context: 'disguises',
        chatId: chat.id,
        wearerCharacterId,
        holderCharacterId,
        names: names.size,
      })
    }
    return [...names]
  } catch (error) {
    logger.warn('[Disguises] Could not read the disguise names a holder knew; using none', {
      context: 'disguises',
      chatId: chat.id,
      error: String(error),
    })
    return []
  }
}
