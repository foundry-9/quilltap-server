/**
 * Who a Librarian's note about a document store is for (#1588).
 *
 * A character's vault is private to its owner unless the chat shares its vaults.
 * A note about a document in one names it, and for a write quotes its text, so
 * the note goes to those who can read the vault: the owner's seat and the
 * operator, or every seat when the vault is open to the room.
 *
 * @module lib/services/librarian-notifications/vault-audience
 */

import { logger } from '@/lib/logger'
import { getRepositories } from '@/lib/repositories/factory'
import { holdersOfStores } from '@/lib/mount-index/store-holders'
import { matchStoreRef } from '@/lib/mount-index/store-ref'
import { vaultBaseName } from '@/lib/mount-index/store-names'
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id'
import { isParticipantPresent, userSeatOf, type ChatMetadataBase } from '@/lib/schemas/chat.types'

type NoteChat = Pick<ChatMetadataBase, 'id'>
  & Partial<Pick<ChatMetadataBase, 'participants' | 'projectId' | 'allowCrossCharacterVaultReads' | 'impersonatingParticipantIds'>>

export interface VaultNoteAudience {
  /** Never empty: an empty list would be public. */
  targets: string[]
  /** Every seat may read the vault. The caller still narrows for a disguise. */
  openToRoom: boolean
}

/** Imported when asked: the tier module brings the settings and the realtime bus with it. */
async function inProjectTier(projectId: string, mountPointId: string): Promise<boolean> {
  const { resolveProjectMountPointIds } = await import('@/lib/mount-index/tiered-mount-pool')
  const { mountPointIds, unread } = await resolveProjectMountPointIds(projectId)
  if (unread.length > 0) {
    logger.warn('[LibrarianNotification] A project\'s stores could not all be listed; a vault not found among them stays private', {
      context: 'librarian-notifications', projectId, mountPointId,
    })
  }
  return mountPointIds.includes(mountPointId)
}

/**
 * The audience of a note about the stores in `refs` (names or ids, `self`
 * included), or null when none of them is a character's vault and the note is
 * the room's. A note about two stores goes to those who can read both.
 *
 * @throws when the stores or their owners cannot be read: the vault may be
 *   somebody's, and the note is then not posted
 */
export async function vaultNoteAudience(
  chat: NoteChat,
  refs: ReadonlyArray<string | null | undefined>,
): Promise<VaultNoteAudience | null> {
  const named = refs.filter((ref): ref is string => !!ref)
  if (named.length === 0) return null

  const repos = getRepositories()
  const seats = (chat.participants ?? []).filter(p => p.status !== 'removed')
  const { rows: stores } = await repos.docMountPoints.readEvery()

  const vaults = named.flatMap(ref => {
    const store = matchStoreRef(ref, stores)?.store
    if (store) return store.storeType === 'character' ? [store] : []
    // `self` in an old row, or a vault that is gone: a vault with no known owner.
    return ref.toLowerCase() === 'self' || vaultBaseName(ref) !== null ? [null] : []
  })
  if (vaults.length === 0) return null

  const ids = vaults.flatMap(store => store?.id ?? [])
  const holders = ids.length > 0 ? await holdersOfStores(ids, ['character']) : []
  let readers = seats
  for (const store of vaults) {
    const ownerIds = new Set(holders.filter(h => h.mountPointId === store?.id).map(h => h.id))
    const owners = new Set(seats.filter(s => s.characterId && ownerIds.has(s.characterId)).map(s => s.id))
    const ownerPresent = seats.some(s => owners.has(s.id) && isParticipantPresent(s.status))
    const shared = chat.allowCrossCharacterVaultReads === true && ownerPresent
    // A vault linked to the chat's project is everyone's to read there. A tier
    // that could not be read does not count as linked.
    const open = shared || (!!store && !!chat.projectId && await inProjectTier(chat.projectId, store.id))
    if (!open) readers = readers.filter(s => owners.has(s.id))
  }

  const operatorSeat = userSeatOf(chat.participants ?? [], chat.impersonatingParticipantIds)
  // The operator's own id is no seat's, so it reaches no character's context.
  const targets = [...new Set([...readers.map(s => s.id), operatorSeat?.id ?? SINGLE_USER_ID])]
  const openToRoom = readers.length === seats.length
  logger.debug('[LibrarianNotification] A note about a character\'s vault goes to those who can read it', {
    context: 'librarian-notifications', chatId: chat.id, seats: seats.length, readers: readers.length, openToRoom,
  })
  return { targets, openToRoom }
}
