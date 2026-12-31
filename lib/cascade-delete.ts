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
import { deleteStoredFile } from '@/lib/files/delete-stored-file'
import {
  findPicturesOnlyIn,
  picturesStillOnlyIn,
  PicturesUncheckedError,
  type OwnedPicture,
} from '@/lib/files/files-of-deleted-chats'
import { pictureLineReader } from '@/lib/files/pictures-in-lines'
import { forEachRow } from '@/lib/utils/for-each-row'
import type { ChatMetadata } from '@/lib/schemas/types'
import { toError } from '@/lib/error-utils'

/**
 * Delete one of a cascade's exclusive files: by its link id through the one
 * delete door, `deleteStoredFile` (refactor 4.17 Phase 8 part 2), which takes
 * its meta, subjects and aliases, and the content when no other link holds it.
 * This is called after the owning rows have gone, so the door still refuses a
 * file that any remaining character or message names, including one added after
 * the check. With `onlyAt` it also keeps a file that has left that place.
 * `gone`: somebody else had deleted it already.
 */
export async function deleteFileCompletely(
  linkId: string,
  onlyAt?: Pick<OwnedPicture, 'mountPointId' | 'relativePath'>,
): Promise<'deleted' | 'kept' | 'gone'> {
  const repos = getRepositories()
  const result = await deleteStoredFile(linkId, onlyAt ? { onlyAt } : {}, repos)
  logger.debug('[CascadeDelete] Stored file delete through the door', { context: { linkId, status: result.status } })
  if (result.status === 'not-found') return result.movedAway ? 'kept' : 'gone'
  return result.status === 'deleted' ? 'deleted' : 'kept'
}

export interface ExclusiveChatInfo {
  chat: ChatMetadata
  messageCount: number
}

export interface CascadeDeletePreview {
  characterId: string
  characterName: string
  exclusiveChats: ExclusiveChatInfo[]
  /** Go with the character, whether or not its chats go. */
  exclusiveCharacterImages: OwnedPicture[]
  /** Go only when the exclusive chats go. No picture is in both lists. */
  exclusiveChatImages: OwnedPicture[]
  /** Why it cannot be told which images may go, or null. Both lists are then empty, and a delete that asks for the images is refused. */
  imagesUnchecked: string | null
  memoryCount: number
}

export interface CascadeDeleteResult {
  /** False when there is no such character: there was none, or another delete took it while this one ran. */
  success: boolean
  deletedChats: number
  deletedImages: number
  deletedMemories: number
  /**
   * Images that were to go and are still there: something took them up or moved
   * them meanwhile, or their delete failed. One that somebody else deleted
   * meanwhile is in neither number.
   */
  keptImages: number
  /** Why images were kept, when what uses them could not be read again; else null. */
  imagesUnchecked: string | null
}

/** A delete that was to take images, when it cannot be told which may go. Nothing has been deleted. */
export class CascadeImagesUncheckedError extends Error {
  constructor(readonly reason: string, options?: { cause?: unknown }) {
    super(`It cannot be told which images may go with the character: ${reason}`, options)
    this.name = 'CascadeImagesUncheckedError'
  }
}

/** How many images are deleted between one look at what uses them and the next. */
const IMAGES_PER_CHECK = 25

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
 * Get a full preview of what will be deleted if a character is deleted with cascade.
 */
export async function getCascadeDeletePreview(
  characterId: string
): Promise<CascadeDeletePreview | null> {
  const repos = getRepositories()
  const character = await repos.characters.findForDelete(characterId)

  if (!character) {
    return null
  }

  const exclusiveChats = await findExclusiveChatsForCharacter(characterId)
  const chatIds = exclusiveChats.map(c => c.chat.id)
  let exclusiveCharacterImages: OwnedPicture[] = []
  let exclusiveChatImages: OwnedPicture[] = []
  let imagesUnchecked: string | null = null
  try {
    // Asked twice: a portrait that one of the chats uses as well goes only with the chat.
    const readLines = pictureLineReader(repos)
    const alone = await findPicturesOnlyIn({ chatIds: [], characterId }, repos, readLines)
    const withChats = chatIds.length > 0 ? await findPicturesOnlyIn({ chatIds, characterId }, repos, readLines) : alone
    const aloneIds = new Set(alone.map(image => image.linkId))
    exclusiveCharacterImages = alone
    exclusiveChatImages = withChats.filter(image => !aloneIds.has(image.linkId))
  } catch (error) {
    if (!(error instanceof PicturesUncheckedError)) throw error
    // The character can still be deleted without its images.
    imagesUnchecked = error.reason
    logger.warn('[CascadeDelete] Could not tell which images only this character uses; offering none', {
      context: { characterId, error: error.message },
    })
  }

  // Get memory count for this character
  const memoryCount = await repos.memories.countByCharacterId(characterId)

  return {
    characterId,
    characterName: character.name,
    exclusiveChats,
    exclusiveCharacterImages,
    exclusiveChatImages,
    imagesUnchecked,
    memoryCount,
  }
}

/**
 * Delete the images that belonged to a deleted character and its chats: the
 * cascade's last step, when no failure can leave a chat or a character without
 * them. What uses them is asked again before each batch. An image that cannot
 * be asked about, or whose delete fails, is kept.
 */
async function deleteOwnedImages(
  images: readonly OwnedPicture[],
  deleted: { characterId: string; chatIds: readonly string[]; keptChatIds: readonly string[] },
): Promise<Pick<CascadeDeleteResult, 'deletedImages' | 'keptImages' | 'imagesUnchecked'>> {
  const { characterId } = deleted
  const readLines = pictureLineReader(getRepositories())
  const batches = Array.from(
    { length: Math.ceil(images.length / IMAGES_PER_CHECK) },
    (_, n) => images.slice(n * IMAGES_PER_CHECK, (n + 1) * IMAGES_PER_CHECK),
  )
  let deletedImages = 0
  let goneImages = 0
  let imagesUnchecked: string | null = null
  // Other work gets its turn between two batches, and never between a batch's
  // check and its delete.
  await forEachRow(batches, async (batch) => {
    if (imagesUnchecked !== null) return
    let still: OwnedPicture[] = []
    try {
      const asked = await picturesStillOnlyIn(batch, deleted, readLines, getRepositories())
      still = asked.still
      goneImages += asked.gone
    } catch (error) {
      if (!(error instanceof PicturesUncheckedError)) throw error
      imagesUnchecked = error.reason
      logger.error('[CascadeDelete] Could not ask again what uses the images; keeping those that are left', {
        context: { characterId, planned: images.length, deletedImages },
      }, error)
    }
    for (const image of still) {
      try {
        const outcome = await deleteFileCompletely(image.linkId, image)
        if (outcome === 'deleted') deletedImages++
        else if (outcome === 'gone') goneImages++
      } catch (err) {
        logger.error(`Failed to delete image ${image.linkId}`, { context: { characterId, linkId: image.linkId } }, toError(err))
      }
    }
  })
  const keptImages = images.length - deletedImages - goneImages
  logger.debug('[CascadeDelete] Images deleted with the character', { context: { characterId, deletedImages, keptImages, goneImages } })
  return { deletedImages, keptImages, imagesUnchecked }
}

/**
 * Execute cascade deletion for a character.
 * Deletes the character along with its memories, and optionally deletes exclusive chats and images.
 *
 * Which images may go is settled first, while the chats and the character are
 * still there to ask about, and they are deleted last.
 *
 * `success` is false when there is no such character: there was none, or
 * another delete took it while this one ran. A delete that fails throws.
 *
 * @throws CascadeImagesUncheckedError when images are asked for and it cannot
 *   be told which may go; nothing has been deleted then
 */
export async function executeCascadeDelete(
  characterId: string,
  options: {
    deleteExclusiveChats: boolean
    deleteExclusiveImages: boolean
  }
): Promise<CascadeDeleteResult> {
  const repos = getRepositories()
  const nothing = { deletedChats: 0, deletedImages: 0, deletedMemories: 0, keptImages: 0, imagesUnchecked: null }
  if (!(await repos.characters.findForDelete(characterId))) return { success: false, ...nothing }

  const removedChats = new Set<string>()
  let deletedMemories = 0

  const exclusiveChats = options.deleteExclusiveChats ? await findExclusiveChatsForCharacter(characterId) : []
  const chatIds = exclusiveChats.map(({ chat }) => chat.id)
  const memoryCount = await repos.memories.countByCharacterId(characterId)
  let images: OwnedPicture[] = []
  if (options.deleteExclusiveImages) {
    try {
      images = await findPicturesOnlyIn({ chatIds, characterId }, repos)
    } catch (error) {
      if (!(error instanceof PicturesUncheckedError)) throw error
      throw new CascadeImagesUncheckedError(error.reason, { cause: error })
    }
  }

  for (const { chat } of exclusiveChats) {
    try {
      if (await repos.chats.delete(chat.id, { discardAttachments: false })) removedChats.add(chat.id)
    } catch (err) {
      logger.error(`Failed to delete chat ${chat.id}`, { context: { chatId: chat.id } }, toError(err))
    }
  }

  // Always delete memories associated with the character. Route through the
  // deletion chokepoint so cross-character links get scrubbed before the rows
  // go away — otherwise every neighbour outside this character keeps a
  // dangling reference to the deleted memory.
  if (memoryCount > 0) {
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
  if (!success) {
    logger.debug('[CascadeDelete] The character was gone before its own delete', { context: { characterId } })
  }
  // A character that another delete took is that one's to finish, its images too.
  const taken = success
    ? await deleteOwnedImages(images, {
      characterId,
      chatIds: [...removedChats],
      keptChatIds: chatIds.filter(id => !removedChats.has(id)),
    })
    : { deletedImages: 0, keptImages: images.length, imagesUnchecked: null }

  return { success, deletedChats: removedChats.size, deletedMemories, ...taken }
}
