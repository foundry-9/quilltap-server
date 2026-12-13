/**
 * Get File Associations
 *
 * Helper function to resolve file association details, including which characters
 * use the file as a default or override image, and which messages have attachments
 * linking to the file.
 *
 * What a file is "for" is its link's subjects (`doc_mount_link_subjects`, what
 * `files.linkedTo` held; refactor 4.17 file identity spec §5.8 step 1), read
 * through `docMountLinkMeta.findSubjectsByLinkIds`.
 */

import { logger } from '@/lib/logger';
import { getRepositories, type RepositoryContainer } from '@/lib/repositories/factory';
import { getErrorMessage } from '@/lib/error-utils';

export interface FileAssociation {
  characters: { id: string; name: string; usage: 'default' | 'override' }[];
  messages: { chatId: string; chatName: string; messageId: string }[];
}

export interface FileAssociationOptions {
  /**
   * The subjects to match messages against in place of the link's own: only
   * for a `files` row no link holds (an archive bundle, a row whose bytes are
   * gone), whose `linkedTo` is all there is.
   */
  subjects?: readonly string[];
}

/**
 * Get all associations for a file (characters using it, messages referencing it)
 *
 * @param fileIds - The ids a reference to the file may hold: its link id (and,
 *   for the Files delete route, the `files` row's own id). The subjects of every
 *   one that names a link are what the file is filed for.
 * @param repos - Repositories for database access
 * @param opts - {@link FileAssociationOptions}
 * @returns FileAssociation object with characters and messages arrays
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
  opts: FileAssociationOptions = {}
): Promise<FileAssociation> {
  const refIds = Array.from(new Set(typeof fileIds === 'string' ? [fileIds] : fileIds)).filter(Boolean);
  const fileId = refIds.join(',');

  let subjects: string[];
  if (opts.subjects) {
    subjects = Array.from(new Set(opts.subjects));
  } else {
    const byLink = await repos.docMountLinkMeta.findSubjectsByLinkIds(refIds);
    subjects = Array.from(new Set(Array.from(byLink.values()).flat()));
  }
  const subjectSet = new Set(subjects);
  logger.debug('Resolving file associations', {
    context: 'getFileAssociations',
    fileId,
    subjectCount: subjects.length,
    subjectsFrom: opts.subjects ? 'row' : 'link',
  });
  const result: FileAssociation = {
    characters: [],
    messages: [],
  };

  // Get base repositories for accessing character queries
  const baseRepos = getRepositories();

  // Query characters using this file as default image
  const defaultImageCharacters = (await Promise.all(refIds.map(id => baseRepos.characters.findByDefaultImageId(id)))).flat();
  // Query characters using this file in avatar overrides
  const overrideImageCharacters = (await Promise.all(refIds.map(id => baseRepos.characters.findByAvatarOverrideImageId(id)))).flat();
  // Build a map to deduplicate characters by ID
  const characterMap = new Map<string, { id: string; name: string; usage: 'default' | 'override' }>();

  // Add default image characters
  for (const char of defaultImageCharacters) {
    characterMap.set(char.id, {
      id: char.id,
      name: char.name,
      usage: 'default',
    });
  }

  // Add override image characters (a character in both keeps 'default')
  for (const char of overrideImageCharacters) {
    if (characterMap.has(char.id)) {
      const existing = characterMap.get(char.id)!;
      characterMap.set(char.id, {
        ...existing,
        usage: existing.usage === 'default' ? 'default' : 'override',
      });
    } else {
      characterMap.set(char.id, {
        id: char.id,
        name: char.name,
        usage: 'override',
      });
    }
  }

  result.characters = Array.from(characterMap.values());

  // A message counts when its attachments name the file and either its chat
  // or the message itself is one of the file's subjects.
  if (subjectSet.size > 0) {
    const chats = await repos.chats.findAll();
    for (const chat of chats) {
      try {
        const chatIsSubject = subjectSet.has(chat.id);
        const messages = await repos.chats.getMessages(chat.id);
        for (const message of messages) {
          // Only process actual messages (not system events)
          if (message.type !== 'message') {
            continue;
          }
          if (message.attachments?.some(id => refIds.includes(id))) {
            if (chatIsSubject || subjectSet.has(message.id)) {
              result.messages.push({
                chatId: chat.id,
                chatName: chat.title,
                messageId: message.id,
              });
            }
          }
        }
      } catch (error) {
        logger.warn('Error processing messages for chat', {
          context: 'getFileAssociations',
          fileId,
          chatId: chat.id,
          error: getErrorMessage(error),
        });
      }
    }
  }
  logger.debug('Resolved file associations', {
    context: 'getFileAssociations',
    fileId,
    characters: result.characters.length,
    messages: result.messages.length,
  });
  return result;
}
