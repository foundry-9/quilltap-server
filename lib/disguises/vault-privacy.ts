/**
 * A disguised wearer's vault, kept from those not in on it (D50).
 *
 * With shared vaults on, a character can read the vaults of the others
 * present — and a vault is named for its owner ("W Character Vault"). While a
 * seat wears a disguise:
 *
 *   - the peer list a character is offered omits the wearer's vault unless
 *     that character is in on it ({@link hiddenPeerCharacterIds});
 *   - anything the room would read about the wearer's activity in its own
 *     vault — a vault-read tool result, a Librarian or Prospero row — goes
 *     only to the wearer, the seats in on it and the operator
 *     ({@link disguisedVaultTargets}).
 *
 * Reads only; never throws (a failed read hides nothing extra and narrows
 * nothing).
 *
 * @module disguises/vault-privacy
 */

import { logger } from '@/lib/logger'
import { isParticipantPresent, type ChatParticipantBase } from '@/lib/schemas/chat.types'
import { loadOutwardCast, ROOM_VIEWER } from '@/lib/characters/outward'
import { loadDisguiseLedger } from './ledger-loader'

/**
 * The real characters whose vaults a caller may not be offered: every seat
 * wearing a disguise the caller's seat is not in on.
 */
export async function hiddenPeerCharacterIds(
  chat: { id: string; participants: ChatParticipantBase[] },
  callerCharacterId: string | null | undefined,
): Promise<Set<string>> {
  const hidden = new Set<string>()
  try {
    const ledger = await loadDisguiseLedger(chat.id)
    if (ledger.isEmpty) return hidden
    const callerSeat = chat.participants.find(p => p.characterId === callerCharacterId && isParticipantPresent(p.status))
    for (const wearing of ledger.currentWearings()) {
      if (wearing.characterId === callerCharacterId) continue
      const knows = callerSeat ? ledger.knows(wearing, { kind: 'seat', participantId: callerSeat.id }) : false
      if (!knows) hidden.add(wearing.characterId)
    }
    if (hidden.size > 0) {
      logger.debug('[Disguises] Hiding disguised wearers\' vaults from a peer', { context: 'disguises', chatId: chat.id, hidden: hidden.size })
    }
  } catch (error) {
    logger.warn('[Disguises] Could not read the ledger for peer vaults', { context: 'disguises', chatId: chat.id, error: String(error) })
  }
  return hidden
}

/**
 * When `participantId` wears a disguise: who may see a row about its own
 * vault — the operator's seat (when given) and every present seat in on it
 * (the wearer sees its own rows as their sender). Null when the seat is not
 * disguised, which leaves the caller's usual rule standing.
 */
export async function disguisedVaultTargets(
  chat: { id: string; participants: ChatParticipantBase[] },
  participantId: string | null | undefined,
  userParticipantId: string | null | undefined,
): Promise<string[] | null> {
  if (!participantId) return null
  try {
    const ledger = await loadDisguiseLedger(chat.id)
    const wearing = ledger.currentWearing(participantId)
    if (!wearing) return null
    const targets = new Set<string>()
    if (userParticipantId) targets.add(userParticipantId)
    targets.add(participantId)
    for (const p of chat.participants) {
      if (p.id === participantId || !isParticipantPresent(p.status)) continue
      if (ledger.knows(wearing, { kind: 'seat', participantId: p.id })) targets.add(p.id)
    }
    return [...targets]
  } catch (error) {
    logger.warn('[Disguises] Could not read the ledger for a vault row\'s targets; the usual rule stands', { context: 'disguises', chatId: chat.id, error: String(error) })
    return null
  }
}

/**
 * A Staff row about to go public that names a disguised wearer's own vault
 * (its store name carries the wearer's name): narrow it to the wearer, the
 * seats in on it and the operator. Answers the targets to use, or null to
 * leave the row as it was. Already-targeted rows are left alone.
 */
export async function narrowRowNamingDisguisedVault(
  chat: { id: string; participants: ChatParticipantBase[] },
  text: string,
  targets: string[] | null,
): Promise<string[] | null> {
  if (targets && targets.length > 0) return null
  try {
    const ledger = await loadDisguiseLedger(chat.id)
    if (ledger.isEmpty) return null
    const { getRepositories } = await import('@/lib/repositories/factory')
    const repos = getRepositories()
    for (const wearing of ledger.currentWearings()) {
      const wearer = await repos.characters.findByIdRaw(wearing.characterId)
      const vaultId = wearer?.characterDocumentMountPointId
      if (!vaultId) continue
      const vault = await repos.docMountPoints.findById(vaultId)
      if (!vault?.name || !text.includes(vault.name)) continue
      logger.debug('[Disguises] A Staff row names a disguised wearer\'s vault; narrowing it', { context: 'disguises', chatId: chat.id })
      // The operator's seat is the `{{user}}` binding's.
      const operatorSeatId = (await loadOutwardCast(chat, ROOM_VIEWER, { ledger })).userBinding()?.participantId ?? null
      return disguisedVaultTargets(chat, wearing.participantId, operatorSeatId)
    }
  } catch (error) {
    logger.warn('[Disguises] Could not check a Staff row for a disguised vault', { context: 'disguises', chatId: chat.id, error: String(error) })
  }
  return null
}
