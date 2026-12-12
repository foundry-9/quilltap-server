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
import { findFileRowForId, findFileRowsForIds, linkIdsForFileRows, resolveStoredFile } from '@/lib/files/stored-file-ref'
import { removeFromCharacterGallery } from '@/lib/photos/character-gallery-service'
import type { ChatMetadata, FileEntry } from '@/lib/schemas/types'
import { toError } from '@/lib/error-utils'

/**
 * Delete a file's bytes from storage and metadata from repository.
 *
 * Exported so the parent-side maintenance sweep can reuse the exact same
 * GC-safe chokepoint: `fileStorageManager.deleteFile` routes `mount-blob:`
 * storage keys through `deleteMountBlob` → `deleteWithGC` (shared bytes
 * survive while any other link references them), then the `files` metadata row
 * is removed. Never delete `files`/`doc_mount_files` rows directly.
 */
export async function deleteFileCompletely(fileId: string): Promise<boolean> {
  const repos = getRepositories()
  const entry = await repos.files.findById(fileId)

  if (!entry) {

    return false
  }

  // Delete the file bytes from storage
  if (entry.storageKey) {
    try {
      await fileStorageManager.deleteFile(entry)

    } catch (error) {
      logger.error('Failed to delete file from storage', { fileId, storageKey: entry.storageKey }, toError(error))
    }
  } else {
    logger.warn('File has no storage key, cannot delete bytes', { fileId })
  }

  // Delete metadata from repository
  const deleted = await repos.files.delete(fileId)

  return deleted
}

export interface ExclusiveChatInfo {
  chat: ChatMetadata
  messageCount: number
}

/**
 * One entry in the cascade-delete preview for "images exclusively used by this
 * character": the link a character reference resolves to (`resolveStoredFile`),
 * and the `files` row that records it when one does. A row is deleted through
 * {@link deleteFileCompletely}, which takes the link it owns; a link no row
 * records (an album picture set as the portrait) leaves the vault through
 * `removeFromCharacterGallery`.
 */
export interface ExclusiveCharacterImage {
  /** The id the character's reference holds. */
  id: string
  /** The link it resolved to. */
  linkId: string
  characterId: string
  file: FileEntry | null
}

export interface CascadeDeletePreview {
  characterId: string
  characterName: string
  exclusiveChats: ExclusiveChatInfo[]
  exclusiveCharacterImages: ExclusiveCharacterImage[]
  exclusiveChatImages: FileEntry[]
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

    // The row behind the reference: by its id, the link it records, or (most
    // rows written before 4.17) the link its alias names.
    const file = await findFileRowForId(id, repos)
    if (!file) {
      // A link no row describes lives in the character's private vault (an
      // album picture), so it is exclusive by construction. Deleting the link
      // reclaims the content only if no other link holds the same bytes.
      seenIds.add(resolved.linkId)
      exclusiveImages.push({ id, linkId: resolved.linkId, characterId, file: null })
      continue
    }

    // A picture with a `files` row: the historic exclusivity check, against
    // both ids a reference to it may hold. What it is filed for is its link's
    // subjects (refactor 4.17 Phase 8; was `files.linkedTo`).
    const subjects = (await repos.docMountLinkMeta.findSubjectsByLinkIds([resolved.linkId])).get(resolved.linkId) ?? []
    const isExclusive = subjects.length === 0 ||
      (subjects.length === 1 && subjects[0] === characterId)
    logger.debug('[CascadeDelete] Character image exclusivity from its subjects', {
      context: { characterId, linkId: resolved.linkId, subjects: subjects.length, isExclusive },
    })
    if (!isExclusive) continue

    const refIds = Array.from(new Set([file.id, resolved.linkId]))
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
 */
export async function findExclusiveImagesForChats(
  chatIds: string[]
): Promise<FileEntry[]> {
  if (chatIds.length === 0) {
    return []
  }

  const repos = getRepositories()
  const exclusiveImages: FileEntry[] = []
  const chatIdSet = new Set(chatIds)

  // Collect all image IDs from messages in these chats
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

  // Fetch all images in batch. An attachment holds a link id (or, written
  // before 4.17, the row's own id); either finds the row, and so does the
  // link of a row that records none, through its alias (#599).
  const rowsByAttachmentId = await findFileRowsForIds(Array.from(imageIdsInChats), repos)
  const images: FileEntry[] = []
  const attachmentIdsByRow = new Map<string, string[]>()
  for (const [attachmentId, row] of rowsByAttachmentId) {
    const seen = attachmentIdsByRow.get(row.id)
    if (seen) {
      seen.push(attachmentId)
    } else {
      attachmentIdsByRow.set(row.id, [attachmentId])
      images.push(row)
    }
  }

  // What each picture is filed for is its link's subjects (refactor 4.17
  // Phase 8; was `files.linkedTo`). A row no link holds any more keeps its
  // own `linkedTo`: its bytes are gone, and only the row is left to judge.
  const linkIdByRow = await linkIdsForFileRows(images, repos)
  const subjectsByLink = await repos.docMountLinkMeta.findSubjectsByLinkIds(Array.from(linkIdByRow.values()))
  logger.debug('[CascadeDelete] Chat image subjects read', {
    context: { chats: chatIds.length, images: images.length, linked: linkIdByRow.size, withSubjects: subjectsByLink.size },
  })

  for (const image of images) {
    // Check if image is linked to other entities (not being deleted)
    const linkId = linkIdByRow.get(image.id)
    const subjects = linkId ? (subjectsByLink.get(linkId) ?? []) : image.linkedTo
    const linkedToOthers = subjects.some(entityId => !chatIdSet.has(entityId))
    if (linkedToOthers) {
      continue
    }

    // Use targeted queries to check if used as character default or override,
    // under either id a reference to it may hold.
    const refIds = Array.from(new Set([
      image.id,
      ...(image.mountLinkId ? [image.mountLinkId] : []),
      ...(linkId ? [linkId] : []),
      ...(attachmentIdsByRow.get(image.id) ?? []),
    ]))
    const users = await Promise.all(refIds.flatMap(refId => [
      repos.characters.findByDefaultImageId(refId),
      repos.characters.findByAvatarOverrideImageId(refId),
    ]))

    const usedByCharacter = users.some(list => list.length > 0)

    if (!usedByCharacter) {
      exclusiveImages.push(image)
    }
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
          await deleteFileCompletely(image.id)
          deletedImages++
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
        if (image.file) {
          await deleteFileCompletely(image.file.id)
          deletedImages++
        } else if (image.linkId) {
          // The character is going: its portrait pointers go with it, so
          // the photo is taken out of what uses it rather than refused.
          const result = await removeFromCharacterGallery({
            characterId: image.characterId,
            linkId: image.linkId,
            dissociate: true,
            repos,
          })
          if (result.deleted) {
            deletedImages++
          }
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
