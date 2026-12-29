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
  /** One of its exclusive chats uses the picture too, so it goes only when those chats go. */
  goesWithChats?: true
}

/**
 * One entry in the preview for the images that go when the exclusive chats go
 * too: a stored file their messages attach, or a picture of the character that
 * those chats use as well.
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
  /** Go with the character, whether or not its chats go. */
  exclusiveCharacterImages: ExclusiveCharacterImage[]
  /** Go only when the exclusive chats go. No picture is in both lists. */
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

/** What names some stored pictures now, by link id. */
interface PictureUses {
  /** The chats, characters and projects that use a picture, by their ids. */
  users: Map<string, Set<string>>
  /** What a picture is filed for: its link's subjects. */
  subjects: Map<string, string[]>
}

/**
 * Read everything that uses these pictures. Each of these reads throws by
 * itself, and so does a project that cannot be read whole: any picture may be
 * its background, so a doubt keeps them all.
 *
 * @throws when any of it cannot be read
 */
async function readPictureUses(linkIds: readonly string[]): Promise<PictureUses> {
  const users = new Map<string, Set<string>>(linkIds.map(linkId => [linkId, new Set()]))
  if (linkIds.length === 0) return { users, subjects: new Map() }
  const repos = getRepositories()
  const subjects = await repos.docMountLinkMeta.findSubjectsByLinkIdsOrThrow(linkIds)
  for (const use of await repos.chats.findAttachmentUses(linkIds)) users.get(use.fileId)?.add(use.chatId)
  for (const use of await repos.chats.findShownPictures(linkIds)) users.get(use.fileId)?.add(use.chatId)
  for (const use of await repos.characters.findPictureUsers(linkIds)) users.get(use.linkId)?.add(use.characterId)
  const { rows: projects, skipped } = await repos.projects.readEvery()
  if (skipped.length > 0) {
    throw new Error(`The backgrounds of ${skipped.length} project(s) could not be read (${skipped.map(row => row.id ?? 'no id').join(', ')})`)
  }
  for (const project of projects) {
    for (const linkId of [project.storyBackgroundImageId, project.staticBackgroundImageId]) {
      if (linkId) users.get(linkId)?.add(project.id)
    }
  }
  return { users, subjects }
}

/**
 * The pictures that nothing keeps: everything that uses one is in `going`, and
 * everything it is filed for is in `owners`.
 */
function unsharedPictureLinks(
  { users, subjects }: PictureUses,
  going: ReadonlySet<string>,
  owners: ReadonlySet<string> = going
): Set<string> {
  const unshared = [...users.keys()].filter(linkId =>
    [...users.get(linkId)!].every(id => going.has(id)) &&
    (subjects.get(linkId) ?? []).every(id => owners.has(id))
  )
  return new Set(unshared)
}

/**
 * Find images that are exclusively associated with a character: its portrait
 * and its chat avatars that are filed for this character or for nothing, and
 * that nothing else uses. One that the character's exclusive chats use as well
 * is listed with `goesWithChats`.
 *
 * @throws when what else uses the images cannot be read, or which images are
 *   the character's
 */
export async function findExclusiveImagesForCharacter(
  characterId: string,
  exclusiveChatIds: readonly string[] = []
): Promise<ExclusiveCharacterImage[]> {
  const repos = getRepositories()
  const character = await repos.characters.findForDelete(characterId)
  if (!character) return []
  if (character.picturesUnreadable) {
    throw new Error("The character's list of chat avatars is damaged, so which pictures are its own cannot be told")
  }

  const files = await resolveStoredFiles(character.pictureIds, repos)
  const uses = await readPictureUses([...new Set(Array.from(files.values(), file => file.linkId))])
  const owners = new Set([characterId])
  const goAlone = unsharedPictureLinks(uses, owners)
  const goWithChats = unsharedPictureLinks(uses, new Set([characterId, ...exclusiveChatIds]), owners)

  const exclusiveImages: ExclusiveCharacterImage[] = []
  for (const [id, { linkId }] of files) {
    // Taken out as it is listed: two references may name one link.
    if (!goWithChats.delete(linkId)) continue
    exclusiveImages.push({ id, linkId, characterId, ...(goAlone.has(linkId) ? {} : { goesWithChats: true as const }) })
  }
  logger.debug('[CascadeDelete] Exclusive character images found', {
    context: {
      characterId, candidates: uses.users.size, goAlone: goAlone.size, goWithChats: exclusiveImages.length - goAlone.size,
    },
  })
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

  // One candidate per stored file: the links the attachments name. A picture
  // the chats only show is not a candidate, since they do not own it: it may be
  // kept in an album, the Library or a document store.
  const files = await resolveStoredFiles(Array.from(imageIdsInChats), repos)
  const uses = await readPictureUses([...new Set(Array.from(files.values(), file => file.linkId))])
  const eligible = unsharedPictureLinks(uses, new Set(chatIds))
  logger.debug('[CascadeDelete] Exclusive chat images found', {
    context: { chats: chatIds.length, attachments: imageIdsInChats.size, candidates: uses.users.size, exclusive: eligible.size },
  })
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
  const character = await repos.characters.findForDelete(characterId)

  if (!character) {
    return null
  }

  const exclusiveChats = await findExclusiveChatsForCharacter(characterId)
  const chatIds = exclusiveChats.map(c => c.chat.id)
  const characterImages = await exclusiveImagesOrNone(characterId, () => findExclusiveImagesForCharacter(characterId, chatIds))
  const attachedImages = await exclusiveImagesOrNone(characterId, () => findExclusiveImagesForChats(chatIds))
  // Never the same picture twice: one the character uses is not among the attached ones.
  const exclusiveCharacterImages = characterImages.filter(image => !image.goesWithChats)
  const exclusiveChatImages = [
    ...characterImages.filter(image => image.goesWithChats).map(({ linkId }) => ({ id: linkId, linkId })),
    ...attachedImages,
  ]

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
 *
 * `success` is false when there is no such character: there was none, or
 * another delete took it while this one ran. A delete that fails throws.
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
  if (!success) {
    logger.debug('[CascadeDelete] The character was gone before its own delete', { context: { characterId } })
  }
  if (success && options.deleteExclusiveImages) {
    const candidates = [...new Set([
      ...preview.exclusiveCharacterImages,
      ...(options.deleteExclusiveChats ? preview.exclusiveChatImages : []),
    ].map(image => image.linkId))]
    // A chat that failed to delete or a reference added while deleting the
    // owners still protects its file. A failed read leaves the files alone.
    const eligible = await exclusiveImagesOrNone(characterId, async () => {
      return [...unsharedPictureLinks(await readPictureUses(candidates), new Set([characterId, ...removedChats]))]
    })
    logger.debug('[CascadeDelete] Images asked about again before they go', {
      context: { characterId, candidates: candidates.length, eligible: eligible.length, turnedAway: candidates.length - eligible.length },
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
