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
import { findUnstoredLegacyRow, resolveStoredFile } from '@/lib/files/stored-file-ref'
import { removeFromCharacterGallery } from '@/lib/photos/character-gallery-service'
import type { ChatMetadata, FileEntry } from '@/lib/schemas/types'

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
      logger.error('Failed to delete file from storage', { fileId, storageKey: entry.storageKey }, error instanceof Error ? error : undefined)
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
  /** The id the character's reference holds (a link id, or a `files.id` not yet rewritten). */
  id: string
  /** The link it resolved to; null for a legacy row no store holds (`file` is then set). */
  linkId: string | null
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
    if (!resolved) {
      // A legacy row no store holds (until Phase 4's boot step files it) is
      // judged by the historic exclusivity check on its own id, as before 4.17.
      const row = await findUnstoredLegacyRow(id, repos)
      if (!row || seenIds.has(row.id)) continue
      const isExclusive = row.linkedTo.length === 0 ||
        (row.linkedTo.length === 1 && row.linkedTo[0] === characterId)
      if (!isExclusive) continue
      const [byDefault, byOverride] = await Promise.all([
        repos.characters.findByDefaultImageId(row.id),
        repos.characters.findByAvatarOverrideImageId(row.id),
      ])
      if ([...byDefault, ...byOverride].some(c => c.id !== characterId)) continue
      seenIds.add(row.id)
      exclusiveImages.push({ id, linkId: null, characterId, file: row })
      continue
    }
    if (seenIds.has(resolved.linkId)) continue

    const file = await repos.files.findByIdOrMountLinkId(id)
    if (!file) {
      // A link no row records lives in the character's private vault (an
      // album picture), so it is exclusive by construction. Deleting the link
      // reclaims the content only if no other link holds the same bytes.
      seenIds.add(resolved.linkId)
      exclusiveImages.push({ id, linkId: resolved.linkId, characterId, file: null })
      continue
    }

    // A picture with a `files` row: the historic exclusivity check, against
    // both ids a reference to it may hold.
    const isExclusive = file.linkedTo.length === 0 ||
      (file.linkedTo.length === 1 && file.linkedTo[0] === characterId)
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
  // before 4.17, the row's own id); either finds the row.
  const images = await repos.files.findByIdsOrMountLinkIds(Array.from(imageIdsInChats))

  for (const image of images) {
    // Check if image is linked to other entities (not being deleted)
    const linkedToOthers = image.linkedTo.some(entityId => !chatIdSet.has(entityId))
    if (linkedToOthers) {
      continue
    }

    // Use targeted queries to check if used as character default or override,
    // under either id a reference to it may hold.
    const refIds = image.mountLinkId ? [image.id, image.mountLinkId] : [image.id]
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
          logger.error(`Failed to delete chat image ${image.id}`, { context: { imageId: image.id } }, err instanceof Error ? err : undefined)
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
        logger.error(`Failed to delete chat ${chat.id}`, { context: { chatId: chat.id } }, err instanceof Error ? err : undefined)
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
          const result = await removeFromCharacterGallery({
            characterId: image.characterId,
            linkId: image.linkId,
            repos,
          })
          if (result.deleted) {
            deletedImages++
          }
        }
      } catch (err) {
        logger.error(`Failed to delete character image ${image.id}`, { context: { imageId: image.id } }, err instanceof Error ? err : undefined)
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
      logger.error(`Failed to delete memories for character ${characterId}`, { context: { characterId } }, err instanceof Error ? err : undefined)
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
    logger.error(`Failed to delete plugin data for character ${characterId}`, { context: { characterId } }, err instanceof Error ? err : undefined)
  }

  // Fold the character's wear-ledger rows into each item's unattributed row:
  // the garments' totals survive the wearer, the attribution does not. A fold
  // rather than SET NULL because the ledger's unique index admits only one
  // unattributed row per item.
  try {
    await repos.wardrobeWear.foldWearerIntoUnattributed(characterId)
    logger.debug('[CascadeDelete] Folded wear-ledger rows into unattributed', { context: { characterId } })
  } catch (err) {
    logger.error(`Failed to fold wear-ledger rows for character ${characterId}`, { context: { characterId } }, err instanceof Error ? err : undefined)
  }

  // Drop the character's avatar timelines: a departed character's history has no reader.
  try {
    await repos.avatarTimeline.deleteByCharacter(characterId)
    logger.debug('[CascadeDelete] Dropped avatar timeline', { context: { characterId } })
  } catch (err) {
    logger.error(`Failed to drop avatar timeline for character ${characterId}`, { context: { characterId } }, err instanceof Error ? err : undefined)
  }

  // Drop the character's disguise ledger rows: the wearer is gone, and so are their wearings.
  try {
    await repos.disguiseTimeline.deleteByCharacter(characterId)
    logger.debug('[CascadeDelete] Dropped disguise ledger rows', { context: { characterId } })
  } catch (err) {
    logger.error(`Failed to drop disguise ledger rows for character ${characterId}`, { context: { characterId } }, err instanceof Error ? err : undefined)
  }

  // Drop the character's outfit timelines: a departed character's history has no reader.
  try {
    await repos.wardrobeHistory.deleteByCharacter(characterId)
    logger.debug('[CascadeDelete] Dropped outfit history', { context: { characterId } })
  } catch (err) {
    logger.error(`Failed to drop outfit history for character ${characterId}`, { context: { characterId } }, err instanceof Error ? err : undefined)
  }

  // Finally delete the character
  await repos.characters.delete(characterId)

  return { success: true, deletedChats, deletedImages, deletedMemories }
}
