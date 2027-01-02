/**
 * The pictures a character's delete may take: the ones made in the chats that
 * are deleted with it, and its own portraits, while nothing else uses them
 * (refactor 5.1, S11.P1). The preview and the delete both ask here, so they
 * cannot differ.
 *
 * A picture is a candidate when it is one of these:
 *  - **made in a deleted chat**: its link's meta says that it is a picture, the chat is among its link's subjects, which
 *    the writers of generated pictures and of composer uploads file, and it is
 *    where those writers put it. That is `chat/` in Quilltap Uploads for an
 *    upload, and Lantern Backgrounds or the vault's portraits for a generated
 *    one. The place is asked because an upload of bytes that are already stored,
 *    and a `.qtap` import, file the chat on a file that was here before;
 *  - **a portrait of the character**, where Quilltap stores one in its vault.
 *    One that was chosen from the Library, an album, another store or another
 *    folder is the person's file.
 *
 * A candidate goes only when all of these hold:
 *  - it is in no album;
 *  - it is filed for nothing but the deleted chats, their lines and the
 *    character. A generated picture may be filed for other characters too: they
 *    are who is in it. An uploaded one that is filed for another was uploaded
 *    for that one;
 *  - no line of another chat carries it as an attachment; no other character,
 *    no other chat's backdrop or portraits, no project's background and not the
 *    operator's profile picture names it. What the text of a line shows is no
 *    use: only attachments count (the owner's ruling, 2027-01-01).
 *
 * What cannot be told (an id that nothing knows, a store that is in a folder)
 * keeps the picture. What cannot be read throws {@link PicturesUncheckedError},
 * and the caller deletes no picture.
 *
 * Server-only.
 *
 * @module lib/files/files-of-deleted-chats
 */

import path from 'path';

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { isInvalidRowError } from '@/lib/database/repository-errors';
import type { AttachmentUse } from '@/lib/database/repositories/chats-messages.ops';
import { CHAT_UPLOADS_FOLDER, isVaultAvatarPath } from '@/lib/file-storage/bridge-path-helpers';
import { getBuiltInStoreIdOrThrow } from '@/lib/instance-settings';
import { isPhotosRelativePath } from '@/lib/photos/photos-paths';
import { findProfilePictures } from './picture-references';
import { findProjectsShowing } from '@/lib/projects/shown-pictures';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { DocMountFileLinkWithContent, DocMountLinkMeta } from '@/lib/schemas/mount-index.types';

const LOG_CONTEXT = 'files.files-of-deleted-chats';

export interface DeletedWithCharacter {
  /** The chats that are deleted with the character; empty when they are kept. */
  chatIds: readonly string[];
  characterId: string;
}

/** A picture that belongs to the character and its deleted chats alone. */
export interface OwnedPicture {
  linkId: string;
  /** Where it was when it was asked about. One that has left that place is kept. */
  mountPointId: string;
  relativePath: string;
  /** What it is filed for: the deleted chats, lines of theirs, characters. */
  subjects: string[];
}

/** It cannot be told which pictures may go. `reason` is for the person, and names no path. */
export class PicturesUncheckedError extends Error {
  constructor(readonly reason: string, options?: { cause?: unknown }) {
    super(`It cannot be told which pictures may go: ${reason}`, options);
    this.name = 'PicturesUncheckedError';
  }
}

/** Why the check could not be made, in words for the person. The log gets the error itself. */
async function uncheckedReason(error: unknown, repos: RepositoryContainer): Promise<string> {
  if (isInvalidRowError(error) && error.collection === 'characters' && error.id) {
    try {
      const { name } = (await repos.characters.findForDelete(error.id)) ?? { name: error.id };
      return `the list of chat avatars of "${name}" is damaged`;
    } catch (second) {
      logger.warn('The damaged character could not be named', { context: LOG_CONTEXT, characterId: error.id, error: getErrorMessage(second) });
    }
  }
  return 'Quilltap could not read what else uses them';
}

/** Run a check; whatever it throws comes out as a {@link PicturesUncheckedError}. */
async function checking<T>(characterId: string, repos: RepositoryContainer, check: () => Promise<T>): Promise<T> {
  try {
    return await check();
  } catch (error) {
    if (error instanceof PicturesUncheckedError) throw error;
    logger.warn('Could not tell which pictures only a character uses', {
      context: LOG_CONTEXT, characterId, error: getErrorMessage(error),
    });
    throw new PicturesUncheckedError(await uncheckedReason(error, repos), { cause: error });
  }
}

interface PictureRecord {
  link: DocMountFileLinkWithContent;
  meta: DocMountLinkMeta | undefined;
}

/** The stored files with these link ids. */
async function readRecords(linkIds: readonly string[], repos: RepositoryContainer): Promise<PictureRecord[]> {
  const ids = [...new Set(linkIds)];
  const metas = await repos.docMountLinkMeta.findByLinkIdsOrThrow(ids);
  return (await repos.docMountFileLinks.findByIdsWithContentOrThrow(ids))
    .map((link) => ({ link, meta: metas.get(link.id) }));
}

/** What can show a stored picture, messages apart. */
export type PictureShownBy = 'project-background' | 'profile-picture' | 'shown-in-chat' | 'character-reference';

/**
 * Which of these pictures something shows other than a message, and one such use
 * of each: the one rule, asked by a character's delete and by the stale-chat
 * sweep. Which messages carry a picture is `chats.findAttachmentUses`, which is
 * dearer, so a caller asks it last or only for what is left. Each kind of use is
 * one read, however many pictures there are, and the characters come last.
 *
 * `passOver` names what does not count for who asks: the backdrop and portraits
 * of some chats, and the portraits of a character.
 *
 * @throws when a use cannot be read, and a {@link PicturesUncheckedError} while
 *   a project has no settings to be found: any picture may be its background
 */
export async function findPicturesShown(
  ids: readonly string[],
  repos: RepositoryContainer,
  passOver: { chatIds?: ReadonlySet<string>; characterId?: string } = {},
): Promise<Map<string, PictureShownBy>> {
  if (ids.length === 0) return new Map();
  const { shown, unread } = await findProjectsShowing(ids, repos);
  if (unread.length > 0) {
    throw new PicturesUncheckedError(
      `the settings of ${unread.join(', ')} are missing, and any picture may be the background there. Restart Quilltap, which puts such a project to rights`,
    );
  }
  const shownBy = new Map<string, PictureShownBy>();
  const note = (use: PictureShownBy, used: Iterable<string>): void => {
    for (const id of used) if (!shownBy.has(id)) shownBy.set(id, use);
  };
  note('project-background', shown);
  note('profile-picture', (await findProfilePictures(ids, repos)).keys());
  note('shown-in-chat', (await repos.chats.findShownPictures(ids)).filter((use) => !passOver.chatIds?.has(use.chatId)).map((use) => use.fileId));
  note('character-reference', (await repos.characters.findPictureUsers(ids)).filter((use) => use.characterId !== passOver.characterId).map((use) => use.linkId));
  logger.debug('Looked up which pictures something shows', { context: LOG_CONTEXT, asked: ids.length, shown: shownBy.size });
  return shownBy;
}

/** Leaves out the pictures that something which is not deleted uses. */
async function withoutThoseInUse(
  pictures: readonly OwnedPicture[],
  { chatIds, characterId }: DeletedWithCharacter,
  attachmentUses: readonly AttachmentUse[],
  repos: RepositoryContainer,
): Promise<OwnedPicture[]> {
  const deletedChats = new Set(chatIds);
  const carried = new Set(attachmentUses.filter((use) => !deletedChats.has(use.chatId)).map((use) => use.fileId));
  const shown = await findPicturesShown(pictures.map(({ linkId }) => linkId), repos, { chatIds: deletedChats, characterId });
  return pictures.filter(({ linkId }) => !carried.has(linkId) && !shown.has(linkId));
}

/**
 * The pictures that belong to a character and to the chats deleted with it
 * alone. See the module note for the rule.
 *
 * @throws PicturesUncheckedError when anything the rule asks cannot be read
 */
export async function findPicturesOnlyIn(
  { chatIds, characterId }: DeletedWithCharacter,
  repos: RepositoryContainer,
): Promise<OwnedPicture[]> {
  return checking(characterId, repos, async () => {
    const character = await repos.characters.findForDelete(characterId);
    if (!character) return [];
    if (character.picturesUnreadable) {
      throw new PicturesUncheckedError(`the list of chat avatars of "${character.name}" is damaged`);
    }

    const filed = new Set(await repos.docMountLinkMeta.findLinkIdsFiledFor(chatIds));
    const records = await readRecords([...character.pictureIds, ...filed], repos);
    if (records.length === 0) return [];

    // Kept in the database alone: a store that an earlier version moved into a folder is the person's to look after.
    const inDatabase = new Set((await repos.docMountPoints.findAllOrThrow())
      .filter((store) => store.mountType === 'database').map((store) => store.id));
    const uploads = await getBuiltInStoreIdOrThrow('userUploadsMountPointId');
    const lantern = await getBuiltInStoreIdOrThrow('lanternBackgroundsMountPointId');
    const vault = character.vaultMountPointId;
    const isMadeInItsChat = ({ link, meta }: PictureRecord): boolean => {
      if (!filed.has(link.id) || (meta?.category !== 'IMAGE' && meta?.category !== 'AVATAR')) return false;
      if (meta.source === 'GENERATED') {
        return link.mountPointId === lantern || (link.mountPointId === vault && isVaultAvatarPath(link.relativePath));
      }
      return meta.source === 'UPLOADED' && link.mountPointId === uploads
        && path.posix.dirname(link.relativePath) === CHAT_UPLOADS_FOLDER;
    };
    // Asked by its place and not by meta: a starter's or an imported card's portrait has none.
    const portraits = new Set(character.pictureIds);
    const isItsPortrait = ({ link }: PictureRecord): boolean =>
      portraits.has(link.id) && link.mountPointId === vault && isVaultAvatarPath(link.relativePath);
    const candidates = records.filter((record) => inDatabase.has(record.link.mountPointId)
      && !isPhotosRelativePath(record.link.relativePath)
      && (isMadeInItsChat(record) || isItsPortrait(record)));

    const ids = candidates.map(({ link }) => link.id);
    const subjectsOf = await repos.docMountLinkMeta.findSubjectsByLinkIdsOrThrow(ids);
    const deletedChats = new Set(chatIds);
    const attachmentUses = await repos.chats.findAttachmentUses(ids);
    const lines = new Set(attachmentUses.filter((use) => deletedChats.has(use.chatId)).map((use) => use.messageId));
    const isOwn = (id: string) => id === characterId || deletedChats.has(id) || lines.has(id);
    const characters = await repos.characters.findIdsAmong([...new Set([...subjectsOf.values()].flat())]);
    const filedForNothingElse = candidates.flatMap(({ link, meta }): OwnedPicture[] => {
      const subjects = subjectsOf.get(link.id) ?? [];
      return subjects.every((id) => isOwn(id) || (meta?.source === 'GENERATED' && characters.has(id)))
        ? [{ linkId: link.id, mountPointId: link.mountPointId, relativePath: link.relativePath, subjects }]
        : [];
    });
    const pictures = await withoutThoseInUse(filedForNothingElse, { chatIds, characterId }, attachmentUses, repos);
    logger.debug('Pictures that only a character and its deleted chats use', {
      context: LOG_CONTEXT,
      characterId,
      chats: chatIds.length,
      portraits: portraits.size,
      filedForTheChats: filed.size,
      candidates: candidates.length,
      filedForNothingElse: filedForNothingElse.length,
      found: pictures.length,
    });
    return pictures;
  });
}

/**
 * Which of the pictures {@link findPicturesOnlyIn} found may still go, asked
 * just before they do: another chat may have taken one up meanwhile, or the
 * person may have moved it. `chatIds` are the chats that really were deleted,
 * so the pictures of one that this delete did not take stay. The character and
 * the lines are gone by now; what the pictures were filed for says who they were.
 * `gone` counts the pictures that somebody else has deleted since.
 *
 * @throws PicturesUncheckedError when anything the rule asks cannot be read
 */
export async function picturesStillOnlyIn(
  pictures: readonly OwnedPicture[],
  input: DeletedWithCharacter & {
    /** Chats that were to be deleted and were not. */
    keptChatIds: readonly string[];
  },
  repos: RepositoryContainer,
): Promise<{ still: OwnedPicture[]; gone: number }> {
  return checking(input.characterId, repos, async () => {
    const ids = pictures.map(({ linkId }) => linkId);
    const now = new Map((await readRecords(ids, repos)).map(({ link }) => [link.id, link]));
    const subjectsNow = await repos.docMountLinkMeta.findSubjectsByLinkIdsOrThrow(ids);
    const candidates = pictures.filter(({ linkId, mountPointId, relativePath, subjects }) => {
      const link = now.get(linkId);
      return link?.mountPointId === mountPointId && link.relativePath === relativePath
        && (subjectsNow.get(linkId) ?? []).every((id) => subjects.includes(id) && !input.keptChatIds.includes(id));
    });
    const gone = pictures.length - now.size;
    const still = await withoutThoseInUse(candidates, input, await repos.chats.findAttachmentUses(ids), repos);
    logger.debug('Asked again about pictures that are about to be deleted', {
      context: LOG_CONTEXT, characterId: input.characterId, asked: pictures.length, still: still.length, gone,
    });
    return { still, gone };
  });
}
