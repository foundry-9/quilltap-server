/**
 * Get File Associations
 *
 * Helper function to resolve file association details, including which characters
 * use the file as a default or override image, which messages have attachments
 * linking to the file, and whether it is the operator's profile picture.
 *
 * Which messages use a file is read from the messages
 * (`chats.findAttachmentUses`), never from what the file is filed for: its
 * link's subjects name owners, and a file attached from a store need have none.
 *
 * The answer decides whether a file is deleted, so a read that fails throws:
 * "nothing uses it" always means that everything was asked and answered.
 */

import { logger } from '@/lib/logger';
import type { CharacterPictureUse } from '@/lib/database/repositories/characters.repository';
import type { AttachmentUse } from '@/lib/database/repositories/chats-messages.ops';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import { findProfilePictures } from './picture-references';

export interface FileAssociation {
  characters: { id: string; name: string; usage: 'default' | 'override' }[];
  messages: { chatId: string; chatName: string; messageId: string }[];
  /** It is the operator's profile picture. Absent when it is not. */
  profile?: true;
}

/** What uses some files, and which message holds which of them. */
export interface FileUses {
  associations: FileAssociation;
  /** An entry for each message and file, for a caller that takes the files off the messages. */
  attachments: AttachmentUse[];
  /** The profile's addresses of each file that is its picture, for a caller that clears them. */
  profileAddresses: ReadonlyMap<string, readonly string[]>;
  /** The files that anything uses, for a caller that judges each by itself. */
  usedIds: ReadonlySet<string>;
}

/** What a chat is called when its row is gone or does not validate. Its message uses the file all the same. */
const UNREADABLE_CHAT_NAME = 'a chat that cannot be opened';

/**
 * Get all associations for a file (characters using it, messages referencing it)
 *
 * @param fileIds - The ids a reference to the file may hold: its link id (and,
 *   for the Files delete route, the `files` row's own id)
 * @param repos - Repositories for database access
 * @returns FileAssociation object with characters and messages arrays
 * @throws when what uses the file cannot be read, or a character's list of
 *   chat avatars is damaged (the error names the character)
 *
 * @example
 * ```typescript
 * const associations = await getFileAssociations(linkId, repos);
 * console.log(associations.characters); // [{ id, name, usage }...]
 * console.log(associations.messages); // [{ chatId, chatName, messageId }...]
 * ```
 */
export async function getFileAssociations(
  fileIds: string | readonly string[],
  repos: RepositoryContainer,
): Promise<FileAssociation> {
  return (await findFileUses(typeof fileIds === 'string' ? [fileIds] : fileIds, repos)).associations;
}

/** {@link getFileAssociations}, with which message holds which file. Throws as it does. */
export async function findFileUses(fileIds: readonly string[], repos: RepositoryContainer): Promise<FileUses> {
  const refIds = Array.from(new Set(fileIds)).filter(Boolean);
  // Strict: a file is deleted when nothing uses it, so a failed read must throw.
  return withStrictRepositoryFailures(async () => {
    const attachments = await repos.chats.findAttachmentUses(refIds);
    const profileAddresses = await findProfilePictures(refIds, repos);
    const characterUses = await repos.characters.findPictureUsers(refIds);
    const associations: FileAssociation = {
      characters: charactersOf(characterUses),
      messages: await messagesOf(attachments, repos),
      ...(profileAddresses.size > 0 ? { profile: true as const } : {}),
    };
    logger.debug('Resolved file associations', {
      context: 'getFileAssociations',
      fileId: refIds.join(','),
      characters: associations.characters.length,
      messages: associations.messages.length,
      profile: associations.profile === true,
    });
    const usedIds = new Set([
      ...attachments.map((use) => use.fileId), ...characterUses.map((use) => use.linkId), ...profileAddresses.keys(),
    ]);
    return { associations, attachments, profileAddresses, usedIds };
  });
}

/** Each character once: those whose portrait it is first, and as 'default' when it is an override too. */
function charactersOf(uses: readonly CharacterPictureUse[]): FileAssociation['characters'] {
  const byId = new Map<string, FileAssociation['characters'][number]>();
  for (const usage of ['default', 'override'] as const) {
    for (const use of uses) {
      if (use.usage === usage && !byId.has(use.characterId)) {
        byId.set(use.characterId, { id: use.characterId, name: use.name, usage });
      }
    }
  }
  return Array.from(byId.values());
}

/** Each message once, with the name of its chat. */
async function messagesOf(uses: readonly AttachmentUse[], repos: RepositoryContainer): Promise<FileAssociation['messages']> {
  if (uses.length === 0) return [];
  const chatIds = Array.from(new Set(uses.map((use) => use.chatId)));
  const names = new Map((await repos.chats.findByIds(chatIds)).map((chat) => [chat.id, chat.title]));
  if (names.size < chatIds.length) {
    logger.warn('A message uses a file, and its chat is gone or does not validate', {
      context: 'getFileAssociations', chatIds: chatIds.filter((id) => !names.has(id)),
    });
  }
  const byId = new Map(uses.map(({ chatId, messageId }) =>
    [messageId, { chatId, chatName: names.get(chatId) ?? UNREADABLE_CHAT_NAME, messageId }]));
  return Array.from(byId.values());
}
