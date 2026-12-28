/**
 * Dissociating a stored file (refactor 4.17 file identity spec §5.8 step 2):
 * take it out of everything that uses it, once its delete has gone through, so
 * no reference goes on naming it.
 *
 * Under every id a reference to the file may hold (its link id, and the id of
 * a `files` row describing it), it:
 *
 *  - removes the id from the attachments of the messages the file is filed
 *    for (its link's subjects: the message itself, or the chat it is in),
 *    appending a note that the attachment was deleted;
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
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { CharacterRow } from '@/lib/schemas/character.types';

const LOG_CONTEXT = 'files.dissociate';

export type DissociateRepos = Pick<
  RepositoryContainer,
  'chats' | 'characters' | 'docMountLinkMeta' | 'docMountFileLinks'
>;

export interface DissociateStoredFileInput {
  /** The link whose subjects say which messages carry the file; null for a row no link holds. */
  linkId: string | null;
  /** Every id a reference to the file may hold (the link id, a `files` row's id). */
  refIds: readonly string[];
  /** The name the note in each message gives the file. */
  fileName: string;
  /**
   * The subjects to walk in place of the link's own: those a delete read
   * before the link went, or the `linkedTo` of a `files` row no link holds.
   */
  subjects?: readonly string[];
  /**
   * The chats whose messages carry the file, when the caller already knows
   * them (a folder delete asked once for all its files): only these are read.
   * Left out, every chat is.
   */
  chatIds?: readonly string[];
  /**
   * The characters have already been taken off the file (a folder delete calls
   * {@link dissociateCharacters} once for all its files), so they are not
   * looked up again.
   */
  charactersDone?: boolean;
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
 * scans the whole table. A character that cannot be updated is logged and
 * passed over, and so is a lookup that fails: the files have already gone.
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
    const row = await repos.characters.findByIdRaw(characterId);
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
    const row = await repos.characters.findByIdRaw(characterId);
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
  const subjects = input.subjects
    ? Array.from(new Set(input.subjects))
    : input.linkId
      ? (await repos.docMountLinkMeta.findSubjectsByLinkIdsOrThrow([input.linkId])).get(input.linkId) ?? []
      : [];
  logger.debug('Dissociating a stored file', {
    context: LOG_CONTEXT,
    linkId: input.linkId,
    refIds,
    subjectCount: subjects.length,
    subjectsFrom: input.subjects ? 'caller' : 'link',
    chatsKnown: input.chatIds?.length ?? null,
  });

  const result: DissociateStoredFileResult = {
    messagesUpdated: 0,
    portraitsCleared: 0,
    overridesCleared: 0,
    subjectsRemoved: 0,
  };

  // Messages: a subject is the message itself, or the chat holding it.
  if (subjects.length > 0) {
    const subjectSet = new Set(subjects);
    const chats = input.chatIds ? input.chatIds.map((id) => ({ id })) : await repos.chats.findAll();
    for (const chat of chats) {
      try {
        const chatIsSubject = subjectSet.has(chat.id);
        // Strict: a transcript that cannot be read is logged below, not taken for an empty one.
        const messages = await withStrictRepositoryFailures(() => repos.chats.getMessages(chat.id));
        for (const message of messages) {
          if (message.type !== 'message') continue;
          if (!chatIsSubject && !subjectSet.has(message.id)) continue;
          const attachments = message.attachments ?? [];
          if (!attachments.some((id) => refIds.includes(id))) continue;
          const note = `\n\n[Attachment "${input.fileName}" deleted ${timestamp}]`;
          const updated = await repos.chats.updateMessage(chat.id, message.id, {
            content: message.content + note,
            attachments: attachments.filter((id) => !refIds.includes(id)),
          });
          if (updated) {
            result.messagesUpdated++;
          } else if (updated === null) {
            logger.warn('A message still names a stored file that was deleted: its update failed, or it has gone', {
              context: LOG_CONTEXT, chatId: chat.id, messageId: message.id, linkId: input.linkId,
            });
          }
        }
      } catch (error) {
        logger.warn('Could not update a chat\'s messages while dissociating a stored file', {
          context: LOG_CONTEXT,
          chatId: chat.id,
          linkId: input.linkId,
          error: getErrorMessage(error),
        });
      }
    }
  }

  if (!input.charactersDone) {
    const cleared = await dissociateCharacters(refIds, repos);
    result.portraitsCleared = cleared.portraitsCleared;
    result.overridesCleared = cleared.overridesCleared;
  }

  if (input.linkId) {
    try {
      result.subjectsRemoved = await repos.docMountFileLinks.removeSubjects(input.linkId);
    } catch (error) {
      logger.warn('Could not remove the link\'s subjects while dissociating a stored file', {
        context: LOG_CONTEXT,
        linkId: input.linkId,
        error: getErrorMessage(error),
      });
    }
  }

  logger.info('Stored file dissociated', { context: LOG_CONTEXT, linkId: input.linkId, ...result });
  return result;
}
