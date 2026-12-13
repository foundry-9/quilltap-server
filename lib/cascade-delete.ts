/**
 * Cascade Delete Utilities
 *
 * Helper functions to find related entities that should be deleted
 * when a character (or other entity) is deleted.
 */

import { logger } from '@/lib/logger'
import { getRepositories } from '@/lib/repositories/factory'
import { cancelHeldAvatarRefreshes } from '@/lib/background-jobs/queue-service'
import { fileStorageManager } from '@/lib/file-storage/manager'
import { retireMemories } from '@/lib/memory/retire'
import { memoryIndex } from '@/lib/memory/index-store'
import { findFileRowForId, findFileRowsForIds, linkIdForFileRow, linkIdsForFileRows, resolveStoredFile, resolveStoredFiles } from '@/lib/files/stored-file-ref'
import { deleteStoredFile } from '@/lib/files/delete-stored-file'
import type { ChatMetadata, FileEntry } from '@/lib/schemas/types'
import { toError } from '@/lib/error-utils'

/**
 * Delete one of a cascade's exclusive files: by its link id through the one
 * delete door, `deleteStoredFile` (refactor 4.17 Phase 8 part 2), which takes
 * the link where it now is (a link moved since it was written is deleted in
 * its new store), its meta, subjects and aliases, the content when no other
 * link holds it, and every `files` row from before 4.18 that describes it.
 * The cascade's own preview is the confirmation, so the file is taken out of
 * what still names it first (`dissociate`: the character being deleted, the
 * messages of the chats being deleted).
 *
 * An id that names no link is a `files` row's: a row with a link (an id
 * written before 4.17) goes through the door by that link; a row no link holds
 * (bytes outside every store) is deleted as a row, its bytes with it.
 */
export async function deleteFileCompletely(id: string): Promise<boolean> {
  const repos = getRepositories()
  const result = await deleteStoredFile(id, { dissociate: true }, repos)
  if (result.status === 'deleted') {
    logger.debug('[CascadeDelete] Deleted a stored file through the door', { context: { linkId: id, rowsDeleted: result.rowsDeleted } })
    return true
  }
  if (result.status === 'in-use') return false

  const row = await findFileRowForId(id, repos)
  if (!row) {
    logger.debug('[CascadeDelete] Nothing to delete under this id', { context: { id } })
    return false
  }
  const linkId = await linkIdForFileRow(row, repos)
  if (linkId) {
    const viaRow = await deleteStoredFile(linkId, { dissociate: true }, repos)
    logger.debug('[CascadeDelete] Deleted a row\'s stored file through the door', { context: { fileId: row.id, linkId, status: viaRow.status } })
    return viaRow.status === 'deleted'
  }

  // A row no link holds: its bytes (outside every store) and the row.
  if (row.storageKey) {
    try {
      await fileStorageManager.deleteFile(row)
    } catch (error) {
      logger.error('Failed to delete file from storage', { fileId: row.id, storageKey: row.storageKey }, toError(error))
    }
  }
  const deleted = await repos.files.delete(row.id)
  logger.debug('[CascadeDelete] Deleted a file row no link holds', { context: { fileId: row.id, deleted } })
  return deleted
}

export interface ExclusiveChatInfo {
  chat: ChatMetadata
  messageCount: number
}

/**
 * One entry in the cascade-delete preview for "images exclusively used by this
 * character": the link a character reference resolves to (`resolveStoredFile`),
 * and the `files` row from before 4.18 that describes it when one does. Both
 * are deleted by the link, through {@link deleteFileCompletely}.
 */
export interface ExclusiveCharacterImage {
  /** The id the character's reference holds. */
  id: string
  /** The link it resolved to. */
  linkId: string
  characterId: string
  file: FileEntry | null
}

/**
 * One entry in the preview for "images exclusively used by these chats": an
 * attachment's stored file, by its link when one holds it (else the id the
 * attachment holds, a `files` row no link holds), with the row from before
 * 4.18 that describes it when there is one.
 */
export interface ExclusiveChatImage {
  /** What the delete is handed: the link id, else the row's id. */
  id: string
  linkId: string | null
  file: FileEntry | null
}

export interface CascadeDeletePreview {
  characterId: string
  characterName: string
  exclusiveChats: ExclusiveChatInfo[]
  exclusiveCharacterImages: ExclusiveCharacterImage[]
  exclusiveChatImages: ExclusiveChatImage[]
  memoryCount: number
}

/**
 * Find chats that are exclusively associated with a character.
 * "Exclusive" means the chat only has this one character as a CHARACTER participant.
 * Chats with multiple characters are not considered exclusive.
 */
export async function findExclusiveChatsForCharacter(
  characterId: string
): Promise<ExclusiveChatInfo[]> {
  const repos = getRepositories()

  // Get all chats that include this character
  const chatsWithCharacter = await repos.chats.findByCharacterId(characterId)

  const exclusiveChats: ExclusiveChatInfo[] = []

  for (const chat of chatsWithCharacter) {
    // Get all AI-controlled CHARACTER participants in this chat
    // User-controlled participants (controlledBy === 'user') are excluded from exclusivity checks
    // since they represent the user's own character and don't affect whether a chat is "exclusive" to an AI character
    const characterParticipants = chat.participants.filter(
      p => p.type === 'CHARACTER' && p.controlledBy !== 'user'
    )

    // If this is the only AI character in the chat, it's exclusive
    if (characterParticipants.length === 1 && characterParticipants[0].characterId === characterId) {
      exclusiveChats.push({
        chat,
        messageCount: chat.messageCount || 0,
      })
    }
  }

  return exclusiveChats
}

/**
 * Find images that are exclusively associated with a character.
 * "Exclusive" means the image is only linked to this character and nothing else.
 * Uses batched queries to avoid N+1 patterns.
 */
export async function findExclusiveImagesForCharacter(
  characterId: string
): Promise<ExclusiveCharacterImage[]> {
  const repos = getRepositories()
  // Raw row: cascade delete/preview only reads DB columns (name, defaultImageId,
  // avatarOverrides) and must work even if the vault is broken — findById would
  // throw CharacterVaultUnavailableError.
  const character = await repos.characters.findByIdRaw(characterId)

  if (!character) {
    return []
  }

  const exclusiveImages: ExclusiveCharacterImage[] = []
  const seenIds = new Set<string>()

  // Candidate ids: the character's defaultImageId plus every avatarOverride.
  const candidateIds = new Set<string>()
  if (character.defaultImageId) {
    candidateIds.add(character.defaultImageId)
  }
  for (const override of character.avatarOverrides || []) {
    if (override.imageId) {
      candidateIds.add(override.imageId)
    }
  }

  for (const id of candidateIds) {
    const resolved = await resolveStoredFile(id, repos)
    if (!resolved) continue
    if (seenIds.has(resolved.linkId)) continue

    // The row from before 4.18 behind the reference, when there is one: by its
    // id, the link it records, or the link its alias names. A file stored since
    // has none (refactor 4.17 Phase 8 part 2); either way the test is the
    // link's.
    const file = await findFileRowForId(id, repos)

    // What it is filed for is its link's subjects (refactor 4.17 Phase 8; was
    // `files.linkedTo`): only this character, or nothing (an album keep
    // carries no subjects).
    const subjects = (await repos.docMountLinkMeta.findSubjectsByLinkIds([resolved.linkId])).get(resolved.linkId) ?? []
    const isExclusive = subjects.length === 0 ||
      (subjects.length === 1 && subjects[0] === characterId)
    logger.debug('[CascadeDelete] Character image exclusivity from its subjects', {
      context: { characterId, linkId: resolved.linkId, hasRow: !!file, subjects: subjects.length, isExclusive },
    })
    if (!isExclusive) continue

    const refIds = Array.from(new Set([resolved.linkId, ...(file ? [file.id] : [])]))
    const users = await Promise.all(refIds.flatMap(refId => [
      repos.characters.findByDefaultImageId(refId),
      repos.characters.findByAvatarOverrideImageId(refId),
    ]))
    const usedElsewhere = users.some(list => list.some(c => c.id !== characterId))
    if (usedElsewhere) continue

    seenIds.add(resolved.linkId)
    exclusiveImages.push({ id, linkId: resolved.linkId, characterId, file })
  }

  logger.debug('[CascadeDelete] Exclusive character images found', {
    context: { characterId, candidates: candidateIds.size, exclusive: exclusiveImages.length },
  })
  return exclusiveImages
}

/**
 * Find images that are exclusively associated with a set of chats.
 * These are images attached to messages in those chats that aren't used elsewhere.
 * Uses batched and targeted queries to avoid N+1 patterns.
 *
 * An attachment holds a link id; one written before 4.17 may hold a `files`
 * row's id, found with its link through the row. Each stored file is judged
 * once, by its link (refactor 4.17 Phase 8 part 2: a file stored since has
 * no row): what it is filed for is its link's subjects, and a row no link
 * holds keeps its own `linkedTo`.
 */
export async function findExclusiveImagesForChats(
  chatIds: string[]
): Promise<ExclusiveChatImage[]> {
  if (chatIds.length === 0) {
    return []
  }

  const repos = getRepositories()
  const exclusiveImages: ExclusiveChatImage[] = []
  const chatIdSet = new Set(chatIds)

  // Collect all attachment ids from messages in these chats
  const imageIdsInChats = new Set<string>()

  for (const chatId of chatIds) {
    const messages = await repos.chats.getMessages(chatId)
    for (const message of messages) {
      if (message.type === 'message' && message.attachments) {
        for (const attachmentId of message.attachments) {
          imageIdsInChats.add(attachmentId)
        }
      }
    }
  }

  if (imageIdsInChats.size === 0) {
    return []
  }

  const attachmentIds = Array.from(imageIdsInChats)
  // The links the attachments name, and the rows from before 4.18 behind
  // them (by row id, recorded link, or alias, #599).
  const [linksById, rowsByAttachmentId] = await Promise.all([
    resolveStoredFiles(attachmentIds, repos),
    findFileRowsForIds(attachmentIds, repos),
  ])
  // A row's link: its recorded link while that exists, else its alias's.
  const rowsToPlace = Array.from(new Map(
    Array.from(rowsByAttachmentId).filter(([attachmentId]) => !linksById.has(attachmentId)).map(([, row]) => [row.id, row]),
  ).values())
  const linkIdByRow = await linkIdsForFileRows(rowsToPlace, repos)
  const linkIdsOfRows = new Map<string, string>()
  const rowsWithoutLink: FileEntry[] = []
  for (const [attachmentId, row] of rowsByAttachmentId) {
    if (linksById.has(attachmentId)) continue
    const linkId = linkIdByRow.get(row.id)
    if (linkId) linkIdsOfRows.set(attachmentId, linkId)
    else if (!rowsWithoutLink.some((r) => r.id === row.id)) rowsWithoutLink.push(row)
  }

  // One candidate per stored file: its link, every attachment id naming it,
  // and its row when there is one.
  const candidates = new Map<string, { id: string; linkId: string | null; file: FileEntry | null; refIds: Set<string>; subjects: string[] }>()
  for (const attachmentId of attachmentIds) {
    const linkId = linksById.get(attachmentId)?.linkId ?? linkIdsOfRows.get(attachmentId)
    if (!linkId) continue
    const row = rowsByAttachmentId.get(attachmentId) ?? null
    const entry = candidates.get(linkId) ?? { id: linkId, linkId, file: null, refIds: new Set<string>([linkId]), subjects: [] }
    entry.refIds.add(attachmentId)
    if (row) {
      entry.file = entry.file ?? row
      entry.refIds.add(row.id)
      if (row.mountLinkId) entry.refIds.add(row.mountLinkId)
    }
    candidates.set(linkId, entry)
  }
  const subjectsByLink = await repos.docMountLinkMeta.findSubjectsByLinkIds(Array.from(candidates.keys()))
  for (const entry of candidates.values()) entry.subjects = subjectsByLink.get(entry.id) ?? []
  for (const row of rowsWithoutLink) {
    const refIds = new Set<string>([row.id, ...(row.mountLinkId ? [row.mountLinkId] : [])])
    for (const [attachmentId, r] of rowsByAttachmentId) if (r.id === row.id) refIds.add(attachmentId)
    candidates.set(`row:${row.id}`, { id: row.id, linkId: null, file: row, refIds, subjects: row.linkedTo })
  }
  logger.debug('[CascadeDelete] Chat image candidates read', {
    context: { chats: chatIds.length, attachments: attachmentIds.length, linked: subjectsByLink.size, candidates: candidates.size, rowsWithoutLink: rowsWithoutLink.length },
  })

  for (const entry of candidates.values()) {
    // Linked to an entity that is not being deleted: not exclusive.
    if (entry.subjects.some(entityId => !chatIdSet.has(entityId))) {
      continue
    }

    // Used as a character default or override, under any id a reference to it may hold.
    const users = await Promise.all(Array.from(entry.refIds).flatMap(refId => [
      repos.characters.findByDefaultImageId(refId),
      repos.characters.findByAvatarOverrideImageId(refId),
    ]))
    if (users.some(list => list.length > 0)) continue

    exclusiveImages.push({ id: entry.id, linkId: entry.linkId, file: entry.file })
  }

  return exclusiveImages
}

/**
 * Get a full preview of what will be deleted if a character is deleted with cascade.
 */
export async function getCascadeDeletePreview(
  characterId: string
): Promise<CascadeDeletePreview | null> {
  const repos = getRepositories()
  // Raw row: cascade delete/preview only reads DB columns (name, defaultImageId,
  // avatarOverrides) and must work even if the vault is broken — findById would
  // throw CharacterVaultUnavailableError.
  const character = await repos.characters.findByIdRaw(characterId)

  if (!character) {
    return null
  }

  const exclusiveChats = await findExclusiveChatsForCharacter(characterId)
  const exclusiveCharacterImages = await findExclusiveImagesForCharacter(characterId)
  const exclusiveChatImages = await findExclusiveImagesForChats(
    exclusiveChats.map(c => c.chat.id)
  )

  // Get memory count for this character
  const memoryCount = await repos.memories.countByCharacterId(characterId)

  return {
    characterId,
    characterName: character.name,
    exclusiveChats,
    exclusiveCharacterImages,
    exclusiveChatImages,
    memoryCount,
  }
}

/**
 * Execute cascade deletion for a character.
 * Deletes the character along with its memories, and optionally deletes exclusive chats and images.
 */
export async function executeCascadeDelete(
  characterId: string,
  options: {
    deleteExclusiveChats: boolean
    deleteExclusiveImages: boolean
  }
): Promise<{
  success: boolean
  deletedChats: number
  deletedImages: number
  deletedMemories: number
}> {
  const repos = getRepositories()
  // Raw row: cascade delete/preview only reads DB columns (name, defaultImageId,
  // avatarOverrides) and must work even if the vault is broken — findById would
  // throw CharacterVaultUnavailableError.
  const character = await repos.characters.findByIdRaw(characterId)

  if (!character) {
    return { success: false, deletedChats: 0, deletedImages: 0, deletedMemories: 0 }
  }

  let deletedChats = 0
  let deletedImages = 0
  let deletedMemories = 0

  // Get preview to know what to delete
  const preview = await getCascadeDeletePreview(characterId)
  if (!preview) {
    return { success: false, deletedChats: 0, deletedImages: 0, deletedMemories: 0 }
  }

  // Delete exclusive chats if requested
  if (options.deleteExclusiveChats) {
    // First delete exclusive chat images if requested
    if (options.deleteExclusiveImages) {
      for (const image of preview.exclusiveChatImages) {
        try {
          if (await deleteFileCompletely(image.id)) deletedImages++
        } catch (err) {
          logger.error(`Failed to delete chat image ${image.id}`, { context: { imageId: image.id } }, toError(err))
        }
      }
    }

    // Then delete the chats
    for (const { chat } of preview.exclusiveChats) {
      try {
        await repos.chats.delete(chat.id)
        await cancelHeldAvatarRefreshes(chat.id)
        deletedChats++
      } catch (err) {
        logger.error(`Failed to delete chat ${chat.id}`, { context: { chatId: chat.id } }, toError(err))
      }
    }
  }

  // Delete exclusive character images if requested
  if (options.deleteExclusiveImages) {
    for (const image of preview.exclusiveCharacterImages) {
      try {
        // By its link, through the door: the character is going, so its
        // portrait pointers go with it rather than refusing the delete.
        if (await deleteFileCompletely(image.linkId)) {
          deletedImages++
        }
      } catch (err) {
        logger.error(`Failed to delete character image ${image.id}`, { context: { imageId: image.id } }, toError(err))
      }
    }
  }

  // Always delete memories associated with the character. Route through the
  // deletion chokepoint so cross-character links get scrubbed before the rows
  // go away — otherwise every neighbour outside this character keeps a
  // dangling reference to the deleted memory.
  if (preview.memoryCount > 0) {
    try {
      const memories = await repos.memories.findByCharacterId(characterId)
      const memoryIds = memories.map(m => m.id)
      deletedMemories = (await retireMemories(memoryIds, { reason: 'character-delete' })).retired
    } catch (err) {
      logger.error(`Failed to delete memories for character ${characterId}`, { context: { characterId } }, toError(err))
    }
  }

  // The vectors lived on the memory rows just retired; drop the cached index.
  memoryIndex.reload(characterId)

  // Delete plugin data associated with the character
  try {
    const deletedPluginData = await repos.characterPluginData.deleteByCharacterId(characterId)
    if (deletedPluginData > 0) {
      logger.info(`Deleted ${deletedPluginData} plugin data entries for character ${characterId}`, { context: { characterId, deletedPluginData } })
    }
  } catch (err) {
    logger.error(`Failed to delete plugin data for character ${characterId}`, { context: { characterId } }, toError(err))
  }

  // Fold the character's wear-ledger rows into each item's unattributed row:
  // the garments' totals survive the wearer, the attribution does not. A fold
  // rather than SET NULL because the ledger's unique index admits only one
  // unattributed row per item.
  try {
    await repos.wardrobeWear.foldWearerIntoUnattributed(characterId)
    logger.debug('[CascadeDelete] Folded wear-ledger rows into unattributed', { context: { characterId } })
  } catch (err) {
    logger.error(`Failed to fold wear-ledger rows for character ${characterId}`, { context: { characterId } }, toError(err))
  }

  // Drop the character's avatar timelines: a departed character's history has no reader.
  try {
    await repos.avatarTimeline.deleteByCharacter(characterId)
    logger.debug('[CascadeDelete] Dropped avatar timeline', { context: { characterId } })
  } catch (err) {
    logger.error(`Failed to drop avatar timeline for character ${characterId}`, { context: { characterId } }, toError(err))
  }

  // Drop the character's disguise ledger rows: the wearer is gone, and so are their wearings.
  try {
    await repos.disguiseTimeline.deleteByCharacter(characterId)
    logger.debug('[CascadeDelete] Dropped disguise ledger rows', { context: { characterId } })
  } catch (err) {
    logger.error(`Failed to drop disguise ledger rows for character ${characterId}`, { context: { characterId } }, toError(err))
  }

  // Drop the character's outfit timelines: a departed character's history has no reader.
  try {
    await repos.wardrobeHistory.deleteByCharacter(characterId)
    logger.debug('[CascadeDelete] Dropped outfit history', { context: { characterId } })
  } catch (err) {
    logger.error(`Failed to drop outfit history for character ${characterId}`, { context: { characterId } }, toError(err))
  }

  // Finally delete the character
  await repos.characters.delete(characterId)

  return { success: true, deletedChats, deletedImages, deletedMemories }
}
