/**
 * Cascade Delete Utilities
 *
 * Helper functions to find related entities that should be deleted
 * when a character (or other entity) is deleted.
 */

import { logger } from '@/lib/logger'
import { getRepositories } from '@/lib/repositories/factory'
import { retireMemories } from '@/lib/memory/retire'
import { memoryIndex } from '@/lib/memory/index-store'
import { resolveStoredFiles } from '@/lib/files/stored-file-ref'
import { deleteStoredFile } from '@/lib/files/delete-stored-file'
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'
import type { ChatMetadata } from '@/lib/schemas/types'
import { getErrorMessage, toError } from '@/lib/error-utils'

/**
 * Delete one of a cascade's exclusive files: by its link id through the one
 * delete door, `deleteStoredFile` (refactor 4.17 Phase 8 part 2), which takes
 * the link where it now is (a link moved since it was written is deleted in
 * its new store), its meta, subjects and aliases, and the content when no
 * other link holds it. This is called after the owning rows have gone. The
 * delete door must still refuse a file named by any remaining character or
 * message, including one added after the preview.
 */
export async function deleteFileCompletely(linkId: string): Promise<boolean> {
  const repos = getRepositories()
  const result = await deleteStoredFile(linkId, {}, repos)
  logger.debug('[CascadeDelete] Stored file delete through the door', { context: { linkId, status: result.status } })
  return result.status === 'deleted'
}

export interface ExclusiveChatInfo {
  chat: ChatMetadata
  messageCount: number
}

/**
 * One entry in the cascade-delete preview for "images exclusively used by this
 * character": the link a character reference resolves to (`resolveStoredFile`),
 * deleted by that link through {@link deleteFileCompletely}.
 */
export interface ExclusiveCharacterImage {
  /** The id the character's reference holds. */
  id: string
  /** The link it resolved to. */
  linkId: string
  characterId: string
}

/**
 * One entry in the preview for "images exclusively used by these chats": an
 * attachment's stored file, by its link.
 */
export interface ExclusiveChatImage {
  /** What the delete is handed: the link id. */
  id: string
  linkId: string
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
 *
 * @throws when what else uses the images cannot be read
 */
async function unsharedPictureLinks(
  linkIds: readonly string[],
  removedChats: ReadonlySet<string>,
  removedCharacter?: string
): Promise<Set<string>> {
  if (linkIds.length === 0) return new Set()
  const repos = getRepositories()
  return withStrictRepositoryFailures(async () => {
    const subjects = await repos.docMountLinkMeta.findSubjectsByLinkIdsOrThrow(linkIds)
    const chats = repos.chats as typeof repos.chats & {
      findAttachmentUses?: (ids: readonly string[]) => Promise<Array<{ fileId: string; chatId: string }>>
      findShownPictures?: (ids: readonly string[]) => Promise<Array<{ fileId: string; chatId: string | null }>>
    }
    const attachments = chats.findAttachmentUses ? await chats.findAttachmentUses(linkIds) : []
    const shown = chats.findShownPictures ? await chats.findShownPictures(linkIds) : []
    const characters = await repos.characters.findPictureUsers(linkIds, removedCharacter)
    const shared = new Set(characters.map(use => use.linkId))
    for (const use of attachments) {
      if (!removedChats.has(use.chatId)) shared.add(use.fileId)
    }
    for (const use of shown) {
      if (use.chatId === null || !removedChats.has(use.chatId)) shared.add(use.fileId)
    }
    const projects = repos.projects && typeof repos.projects.findAll === 'function'
      ? await repos.projects.findAll()
      : []
    for (const project of projects) {
      for (const projectLinkId of [project.storyBackgroundImageId, project.staticBackgroundImageId]) {
        if (typeof projectLinkId === 'string' && linkIds.includes(projectLinkId)) shared.add(projectLinkId)
      }
    }
    return new Set(linkIds.filter(linkId =>
      !shared.has(linkId) &&
      !(subjects.get(linkId) ?? []).some(id => id !== removedCharacter && !removedChats.has(id))
    ))
  })
}

async function findCharacterForDelete(characterId: string): Promise<{ id: string; name: string; pictureIds: string[] } | null> {
  const repos = getRepositories()
  const characters = repos.characters as typeof repos.characters & {
    findForDelete?: (id: string) => Promise<{ id: string; name: string; pictureIds: string[] } | null>
    findByIdRaw?: (id: string) => Promise<{ id: string; name: string; defaultImageId?: string | null; avatarOverrides?: unknown } | null>
  }
  if (characters.findForDelete) return characters.findForDelete(characterId)
  const row = await characters.findByIdRaw?.(characterId)
  if (!row) return null
  const pictureIds = new Set<string>()
  if (row.defaultImageId) pictureIds.add(row.defaultImageId)
  if (Array.isArray(row.avatarOverrides)) {
    for (const override of row.avatarOverrides) {
      if (override && typeof override === 'object' && typeof (override as { imageId?: unknown }).imageId === 'string') {
        pictureIds.add((override as { imageId: string }).imageId)
      }
    }
  }
  return { id: row.id, name: row.name, pictureIds: [...pictureIds] }
}

export async function findExclusiveImagesForCharacter(
  characterId: string
): Promise<ExclusiveCharacterImage[]> {
  const repos = getRepositories()
  const character = await findCharacterForDelete(characterId)
  if (!character || character.pictureIds.length === 0) return []
  const files = await resolveStoredFiles(character.pictureIds, repos)
  const eligible = await unsharedPictureLinks(
    [...new Set([...files.values()].map(file => file.linkId))],
    new Set(),
    characterId
  )
  const exclusiveImages: ExclusiveCharacterImage[] = []
  for (const [id, file] of files) {
    if (eligible.delete(file.linkId)) exclusiveImages.push({ id, linkId: file.linkId, characterId })
  }
  return exclusiveImages
}

/**
 * Find images that are exclusively associated with a set of chats.
 * These are images attached to messages in those chats that aren't used elsewhere.
 * Uses batched and targeted queries to avoid N+1 patterns.
 *
 * An attachment holds a link id (refactor 4.17 Phase 4 rewrote older ones);
 * an id that names no link names nothing. Each stored file is judged once,
 * by its link: what it is filed for is its link's subjects.
 *
 * @throws when what else uses the images cannot be read
 */
export async function findExclusiveImagesForChats(
  chatIds: string[]
): Promise<ExclusiveChatImage[]> {
  if (chatIds.length === 0) {
    return []
  }

  const repos = getRepositories()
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

  const attachmentIds = Array.from(imageIdsInChats)
  // Message attachments and direct chat displays are both candidates. A chat
  // background or avatar may be the only reference to a stored picture.
  const attachmentFiles = await resolveStoredFiles(attachmentIds, repos)
  const shownRefs = 'findShownPicturesInChats' in repos.chats
    ? await repos.chats.findShownPicturesInChats(chatIds)
    : []
  const shownFiles = await resolveStoredFiles(shownRefs.map(({ fileId }) => fileId), repos)
  const linkIds = [...new Set([
    ...Array.from(attachmentFiles.values(), (r) => r.linkId),
    ...Array.from(shownFiles.values(), (r) => r.linkId),
  ])]
  const eligible = await unsharedPictureLinks([...new Set(linkIds)], new Set(chatIds))
  return Array.from(eligible, linkId => ({ id: linkId, linkId }))
}

/**
 * The images `find` lists, or none when what else uses them cannot be read:
 * those are kept, and the character can still be deleted.
 */
async function exclusiveImagesOrNone<T>(characterId: string, find: () => Promise<T[]>): Promise<T[]> {
  try {
    return await find()
  } catch (error) {
    logger.warn('[CascadeDelete] Could not tell which images only this character uses; keeping them', {
      context: { characterId, error: getErrorMessage(error) },
    })
    return []
  }
}

/**
 * Get a full preview of what will be deleted if a character is deleted with cascade.
 */
export async function getCascadeDeletePreview(
  characterId: string
): Promise<CascadeDeletePreview | null> {
  const repos = getRepositories()
  const character = await findCharacterForDelete(characterId)

  if (!character) {
    return null
  }

  const exclusiveChats = await findExclusiveChatsForCharacter(characterId)
  const exclusiveCharacterImages = await exclusiveImagesOrNone(characterId, () => findExclusiveImagesForCharacter(characterId))
  const exclusiveChatImages = await exclusiveImagesOrNone(characterId, () =>
    findExclusiveImagesForChats(exclusiveChats.map(c => c.chat.id))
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
  const removedChats = new Set<string>()
  let deletedImages = 0
  let deletedMemories = 0

  // Get preview to know what to delete
  const preview = await getCascadeDeletePreview(characterId)
  if (!preview) {
    return { success: false, deletedChats: 0, deletedImages: 0, deletedMemories: 0 }
  }

  if (options.deleteExclusiveChats) {
    for (const { chat } of preview.exclusiveChats) {
      try {
        if (await repos.chats.delete(chat.id, { discardAttachments: false })) removedChats.add(chat.id)
      } catch (err) {
        logger.error(`Failed to delete chat ${chat.id}`, { context: { chatId: chat.id } }, toError(err))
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

  const success = await repos.characters.delete(characterId)
  if (success && options.deleteExclusiveImages) {
    const candidates = [
      ...preview.exclusiveCharacterImages,
      ...(options.deleteExclusiveChats ? preview.exclusiveChatImages : []),
    ].map(image => image.linkId)
    // A chat that failed to delete or a reference added while deleting the
    // owners still protects its file. A failed read leaves the files alone.
    const eligible = await exclusiveImagesOrNone(characterId, async () => {
      return [...await unsharedPictureLinks([...new Set(candidates)], removedChats, characterId)]
    })
    for (const linkId of eligible) {
      try {
        if (await deleteFileCompletely(linkId)) deletedImages++
      } catch (err) {
        logger.error(`Failed to delete image ${linkId}`, { context: { linkId } }, toError(err))
      }
    }
  }

  return { success, deletedChats: removedChats.size, deletedImages, deletedMemories }
}
