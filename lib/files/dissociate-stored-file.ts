/**
 * Dissociating a stored file (refactor 4.17 file identity spec §5.8 step 2):
 * take it out of everything that uses it, once its delete has gone through, so
 * no reference goes on naming it.
 *
 * Under every id a reference to the file may hold (its link id, and the id of
 * a `files` row describing it), it:
 *
 *  - removes the id from the attachments of the messages the caller found
 *    using the file (`chats.findAttachmentUses`), and of no others, appending
 *    a note that the attachment was deleted;
 *  - clears a character's `defaultImageId` that names it;
 *  - drops the `avatarOverrides` entries that name it;
 *  - removes the link's subjects (`docMountFileLinks.removeSubjects`; raw
 *    mount-index deletes stay in the links repository).
 *
 * Moved here from the Files delete route (its `shared.ts`, now gone)
 * so `deleteStoredFile` (`./delete-stored-file.ts`), the one delete door, can
 * run it for every route that deletes a stored file.
 *
 * @module lib/files/dissociate-stored-file
 */

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import type { CharacterUpdate } from '@/lib/database/repositories/characters.repository';
import type { AttachmentUse } from '@/lib/database/repositories/chats-messages.ops';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { CharacterRow } from '@/lib/schemas/character.types';

const LOG_CONTEXT = 'files.dissociate';

export type DissociateRepos = Pick<
  RepositoryContainer,
  'chats' | 'characters' | 'docMountFileLinks' | 'users'
>;

export interface DissociateStoredFileInput {
  /** The file's link, whose subjects are removed. */
  linkId: string;
  /** Every id a reference to the file may hold (the link id, a `files` row's id). */
  refIds: readonly string[];
  /** The name the note in each message gives the file. */
  fileName: string;
  /** The messages that use the file, as the delete found them. Only these are read and changed. */
  uses: readonly Pick<AttachmentUse, 'chatId' | 'messageId'>[];
  /**
   * The characters have already been taken off the file (a folder delete calls
   * {@link dissociateCharacters} once for all its files), so they are not
   * looked up again.
   */
  charactersDone?: boolean;
  /**
   * The addresses the profile named this file by, as the delete found them. The
   * aliases of a retired id have gone with the file, so they cannot be asked now.
   */
  profileAddresses?: readonly string[];
}

/** What was changed: a write that failed is not counted. */
export interface DissociateStoredFileResult {
  messagesUpdated: number;
  portraitsCleared: number;
  overridesCleared: number;
  subjectsRemoved: number;
}

/**
 * Clear every portrait (`defaultImageId`) and per-chat avatar override that
 * names one of these ids. One character lookup in all, however many ids: it
 * scans the whole table. A character that cannot be read or updated is logged
 * and passed over, and so is a lookup that fails: the files have already gone.
 */
export async function dissociateCharacters(
  ids: readonly string[],
  repos: Pick<DissociateRepos, 'characters'>,
): Promise<Pick<DissociateStoredFileResult, 'portraitsCleared' | 'overridesCleared'>> {
  const refIds = new Set(ids.filter(Boolean));
  const result = { portraitsCleared: 0, overridesCleared: 0 };
  if (refIds.size === 0) return result;

  const failed = (field: string, characterId: string | null, error: unknown): void => {
    logger.warn(`Could not clear ${field} while dissociating stored files`, {
      context: LOG_CONTEXT,
      characterId,
      files: refIds.size,
      firstRefId: ids[0],
      error: error ? getErrorMessage(error) : 'The character could not be read or updated',
    });
  };

  /** The row as it stands, or null, logged, when it cannot be read. */
  const readRow = async (field: string, characterId: string): Promise<CharacterRow | null> => {
    try {
      return await repos.characters.findByIdRaw(characterId);
    } catch (error) {
      failed(field, characterId, error);
      return null;
    }
  };

  /** Make one change, and say whether the row has it. */
  const clear = async (field: string, characterId: string, patch: CharacterUpdate, isClear: (row: CharacterRow) => boolean): Promise<boolean> => {
    let refusal: unknown = null;
    try {
      if (await repos.characters.update(characterId, patch)) return true;
    } catch (error) {
      refusal = error;
    }
    // An update answers with the whole character, so with an unreadable vault
    // it throws after the column was written. The row says which it was.
    const row = await readRow(field, characterId);
    if (row && isClear(row)) return true;
    failed(field, characterId, refusal);
    return false;
  };

  let users: Awaited<ReturnType<typeof repos.characters.findPictureUsers>> = [];
  try {
    users = await repos.characters.findPictureUsers([...refIds]);
  } catch (error) {
    failed('the portraits and avatar overrides', null, error);
  }
  const using = (usage: 'default' | 'override') =>
    new Set(users.filter((use) => use.usage === usage).map((use) => use.characterId));

  for (const characterId of using('default')) {
    const cleared = await clear('a portrait', characterId, { defaultImageId: null },
      (row) => !row.defaultImageId || !refIds.has(row.defaultImageId));
    if (cleared) result.portraitsCleared++;
  }

  for (const characterId of using('override')) {
    // Read now, not with the lookup: the list is written back whole.
    const row = await readRow('an avatar override', characterId);
    if (!row) {
      failed('an avatar override', characterId, null);
      continue;
    }
    const remaining = row.avatarOverrides.filter((override) => !refIds.has(override.imageId));
    const cleared = await clear('an avatar override', characterId, { avatarOverrides: remaining },
      (after) => !after.avatarOverrides.some((override) => refIds.has(override.imageId)));
    if (cleared) result.overridesCleared += row.avatarOverrides.length - remaining.length;
  }

  logger.debug('Took stored files off the characters using them', {
    context: LOG_CONTEXT,
    files: refIds.size,
    ...result,
  });
  return result;
}

/** Take a stored file out of every attachment list and avatar field that names it. */
export async function dissociateStoredFile(
  input: DissociateStoredFileInput,
  repos: DissociateRepos,
): Promise<DissociateStoredFileResult> {
  const refIds = Array.from(new Set(input.refIds.filter(Boolean)));
  const timestamp = new Date().toISOString();
  logger.debug('Dissociating a stored file', {
    context: LOG_CONTEXT,
    linkId: input.linkId,
    refIds,
    messages: input.uses.length,
  });

  const result: DissociateStoredFileResult = {
    messagesUpdated: 0,
    portraitsCleared: 0,
    overridesCleared: 0,
    subjectsRemoved: 0,
  };

  for (const { chatId, messageId } of input.uses) {
    try {
      // Read now, not with the uses: it may have been edited since.
      const message = await repos.chats.findMessage(chatId, messageId);
      if (message?.type !== 'message') continue;
      const attachments = message.attachments ?? [];
      if (!attachments.some((id) => refIds.includes(id))) {
        // A damaged list is read as an empty one; writing that back would drop whatever else it held.
        logger.warn('A message was left as it is: it no longer names the deleted file, or its list of attachments is damaged', {
          context: LOG_CONTEXT, chatId, messageId, linkId: input.linkId,
        });
        continue;
      }
      const updated = await repos.chats.updateMessage(chatId, messageId, {
        content: `${message.content}\n\n[Attachment "${input.fileName}" deleted ${timestamp}]`,
        attachments: attachments.filter((id) => !refIds.includes(id)),
      });
      if (updated) {
        result.messagesUpdated++;
      } else if (updated === null) {
        logger.debug('A message that named a deleted stored file has gone as well', {
          context: LOG_CONTEXT, chatId, messageId, linkId: input.linkId,
        });
      }
    } catch (error) {
      logger.warn('A message still names a stored file that was deleted: it could not be read or updated', {
        context: LOG_CONTEXT, chatId, messageId, linkId: input.linkId, error: getErrorMessage(error),
      });
    }
  }

  if (!input.charactersDone) {
    const cleared = await dissociateCharacters(refIds, repos);
    result.portraitsCleared = cleared.portraitsCleared;
    result.overridesCleared = cleared.overridesCleared;
  }

  if (input.profileAddresses?.length) {
    try {
      await repos.users.clearImages(input.profileAddresses);
    } catch (error) {
      logger.warn('Could not clear the profile picture while dissociating a stored file', {
        context: LOG_CONTEXT, linkId: input.linkId, error: getErrorMessage(error),
      });
    }
  }

  try {
    result.subjectsRemoved = await repos.docMountFileLinks.removeSubjects(input.linkId);
  } catch (error) {
    logger.warn('Could not remove the link\'s subjects while dissociating a stored file', {
      context: LOG_CONTEXT,
      linkId: input.linkId,
      error: getErrorMessage(error),
    });
  }

  logger.info('Stored file dissociated', { context: LOG_CONTEXT, linkId: input.linkId, ...result });
  return result;
}
