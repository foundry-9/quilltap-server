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
import { deleteStoredFiles } from '@/lib/files/delete-stored-file'
import {
  findPicturesOnlyIn,
  picturesStillOnlyIn,
  PicturesUncheckedError,
  type OwnedPicture,
} from '@/lib/files/files-of-deleted-chats'
import { forEachRow } from '@/lib/utils/for-each-row'
import type { ChatMetadata } from '@/lib/schemas/types'
import { removeFromRosters } from '@/lib/projects/remove-from-rosters'
import { getErrorMessage, toError } from '@/lib/error-utils'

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
    const alone = await findPicturesOnlyIn({ chatIds: [], characterId }, repos)
    const withChats = chatIds.length > 0 ? await findPicturesOnlyIn({ chatIds, characterId }, repos) : alone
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

  // A failed count throws: it is not "no memories".
  const memoryCount = (await repos.memories.countByCharacterIds([characterId])).get(characterId) ?? 0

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
 * them. What uses them is asked again before each batch. The batch then goes
 * through the one delete door, `deleteStoredFiles`, which asks once more for the
 * whole batch, refuses each image that anything still names, and keeps one that
 * has left its place. An image that cannot be asked about, or whose delete
 * fails, is kept.
 */
async function deleteOwnedImages(
  images: readonly OwnedPicture[],
  deleted: { characterId: string; chatIds: readonly string[]; keptChatIds: readonly string[] },
): Promise<Pick<CascadeDeleteResult, 'deletedImages' | 'keptImages' | 'imagesUnchecked'>> {
  const { characterId } = deleted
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
      const asked = await picturesStillOnlyIn(batch, deleted, getRepositories())
      still = asked.still
      goneImages += asked.gone
    } catch (error) {
      if (!(error instanceof PicturesUncheckedError)) throw error
      imagesUnchecked = error.reason
      logger.error('[CascadeDelete] Could not ask again what uses the images; keeping those that are left', {
        context: { characterId, planned: images.length, deletedImages },
      }, error)
    }
    if (still.length === 0) return
    try {
      const linkIds = still.map(image => image.linkId)
      const eachAt = new Map(still.map(image => [image.linkId, image]))
      const outcome = await deleteStoredFiles(linkIds, { eachAt }, getRepositories())
      deletedImages += outcome.deleted.length
      goneImages += outcome.gone.length
    } catch (err) {
      logger.error('[CascadeDelete] Failed to delete a batch of images; keeping them', {
        context: { characterId, images: still.length },
      }, toError(err))
    }
  })
  const keptImages = images.length - deletedImages - goneImages
  logger.debug('[CascadeDelete] Images deleted with the character', { context: { characterId, deletedImages, keptImages, goneImages } })
  return { deletedImages, keptImages, imagesUnchecked }
}

/**
 * Take a character that has gone out of what named it: its groups, the rosters
 * of projects and the partner fields of other characters. Each step is on its
 * own, and one that fails is logged and does not make the delete a failure.
 */
async function leaveReferences(characterId: string): Promise<void> {
  const repos = getRepositories()
  const steps: Array<[string, () => Promise<number>]> = [
    ['memberships', () => repos.groupCharacterMembers.deleteByCharacterId(characterId)],
    ['rosters', () => removeFromRosters(characterId, repos)],
    ['partners', () => repos.characters.removePartnerFromAll(characterId)],
  ]
  for (const [step, work] of steps) {
    try {
      logger.debug('[CascadeDelete] Cleaned up after the character', { context: { characterId, step, changed: await work() } })
    } catch (err) {
      logger.warn('[CascadeDelete] A clean-up after the character failed; what named it is left behind', {
        context: { characterId, step, error: getErrorMessage(err) },
      })
    }
  }
}

/**
 * Execute cascade deletion for a character.
 * Deletes the character along with its memories, and optionally deletes exclusive chats and images.
 *
 * Which images may go is settled first, while the chats and the character are
 * still there to ask about, and they are deleted last. The memories are read
 * first too. While they cannot be read, nothing is deleted.
 *
 * A chat or a memory that cannot be deleted stops the delete: the character
 * stays, and a second try finishes. The chats that went before it are gone.
 * With `keepReferences` the memories stop nothing.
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
    /**
     * Keep the character's groups, its places on rosters and other characters'
     * partner fields: for a caller that puts it back under the same id. Its
     * memories then do not stop the delete, because those that stay have their
     * owner again, and the caller may have deleted another character already.
     */
    keepReferences?: boolean
  }
): Promise<CascadeDeleteResult> {
  const repos = getRepositories()
  const nothing = { deletedChats: 0, deletedImages: 0, deletedMemories: 0, keptImages: 0, imagesUnchecked: null }
  if (!(await repos.characters.findForDelete(characterId))) return { success: false, ...nothing }

  const removedChats = new Set<string>()

  const exclusiveChats = options.deleteExclusiveChats ? await findExclusiveChatsForCharacter(characterId) : []
  const chatIds = exclusiveChats.map(({ chat }) => chat.id)
  // Asked before anything goes, and again for the ids once the chats have gone.
  if (!options.keepReferences) await repos.memories.findStoredIdsByCharacterId(characterId)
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
      logger.error('[CascadeDelete] A chat could not be deleted; the character stays', {
        context: { characterId, chatId: chat.id, deletedChats: removedChats.size, chats: chatIds.length },
      }, toError(err))
      throw err
    }
  }

  // Always delete memories associated with the character. Route through the
  // deletion chokepoint so cross-character links get scrubbed before the rows
  // go away — otherwise every neighbour outside this character keeps a
  // dangling reference to the deleted memory. A failure stops the delete:
  // nothing would ever take memories whose character has gone. One that comes
  // back under its id still owns them, and stopping could keep it from coming back.
  let deletedMemories = 0
  try {
    const memoryIds = await repos.memories.findStoredIdsByCharacterId(characterId)
    deletedMemories = (await retireMemories(memoryIds, { reason: 'character-delete' })).retired
  } catch (err) {
    const goesOn = options.keepReferences === true
    logger.error(`[CascadeDelete] The memories could not be deleted; ${goesOn ? 'the delete goes on without them' : 'the character stays'}`, {
      context: { characterId, deletedChats: removedChats.size },
    }, toError(err))
    if (!goesOn) throw err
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
  // Drop the character's disguise ledger rows once the character is gone: a
  // delete that fails leaves the character in its chats, and its rows with it.
  if (success) {
    try {
      await repos.disguiseTimeline.deleteByCharacter(characterId)
      logger.debug('[CascadeDelete] Dropped disguise ledger rows', { context: { characterId } })
    } catch (err) {
      logger.error(`Failed to drop disguise ledger rows for character ${characterId}`, { context: { characterId } }, toError(err))
    }
  }
  if (success && !options.keepReferences) await leaveReferences(characterId)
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
