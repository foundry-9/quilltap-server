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
 * Reads only. Each throws when what it asks cannot be read, because "nobody is
 * disguised" offers the vault and leaves the row public. A caller that goes on
 * takes the narrowest audience (`toolWhisperContextFor`) or posts nothing.
 *
 * @module disguises/vault-privacy
 */

import { logger } from '@/lib/logger'
import { isParticipantPresent, type ChatParticipantBase } from '@/lib/schemas/chat.types'
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'
import { loadOutwardCast, ROOM_VIEWER } from '@/lib/characters/outward'
import { loadDisguiseLedger } from './ledger-loader'

/**
 * The real characters whose vaults a caller may not be offered: every seat
 * wearing a disguise the caller's seat is not in on.
 *
 * @throws RepositoryReadError when the ledger cannot be read
 */
export async function hiddenPeerCharacterIds(
  chat: { id: string; participants: ChatParticipantBase[] },
  callerCharacterId: string | null | undefined,
): Promise<Set<string>> {
  const hidden = new Set<string>()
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
  return hidden
}

/**
 * When `participantId` wears a disguise: who may see a row about its own
 * vault — the operator's seat (when given) and every present seat in on it
 * (the wearer sees its own rows as their sender). Null when the seat is not
 * disguised, which leaves the caller's usual rule standing.
 *
 * @throws RepositoryReadError when the ledger cannot be read
 */
export async function disguisedVaultTargets(
  chat: { id: string; participants: ChatParticipantBase[] },
  participantId: string | null | undefined,
  userParticipantId: string | null | undefined,
): Promise<string[] | null> {
  if (!participantId) return null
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
}

/**
 * A Staff row about to go public that names a disguised wearer's own vault
 * (its store name carries the wearer's name): narrow it to the wearer, the
 * seats in on it and the operator. Answers the targets to use, or null to
 * leave the row as it was. Already-targeted rows are left alone.
 *
 * @throws UnreadableError when the ledger, the wearer or the vault's name cannot
 *   be read: the row is then not posted
 */
export async function narrowRowNamingDisguisedVault(
  chat: { id: string; participants: ChatParticipantBase[] },
  text: string,
  targets: string[] | null,
): Promise<string[] | null> {
  if (targets && targets.length > 0) return null
  const ledger = await loadDisguiseLedger(chat.id)
  if (ledger.isEmpty) return null
  const { getRepositories } = await import('@/lib/repositories/factory')
  const repos = getRepositories()
  for (const wearing of ledger.currentWearings()) {
    // Strict: a vault whose name could not be read may be the one this row names.
    const vault = await withStrictRepositoryFailures(async () => {
      const vaultId = (await repos.characters.findByIdRaw(wearing.characterId))?.characterDocumentMountPointId
      return vaultId ? repos.docMountPoints.findById(vaultId) : null
    })
    if (!vault?.name || !text.includes(vault.name)) continue
    logger.debug('[Disguises] A Staff row names a disguised wearer\'s vault; narrowing it', { context: 'disguises', chatId: chat.id })
    // The operator's seat is the `{{user}}` binding's.
    const operatorSeatId = (await loadOutwardCast(chat, ROOM_VIEWER, { ledger })).userBinding()?.participantId ?? null
    return disguisedVaultTargets(chat, wearing.participantId, operatorSeatId)
  }
  return null
}
