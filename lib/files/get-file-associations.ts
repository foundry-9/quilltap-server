/**
 * Get File Associations
 *
 * Helper function to resolve file association details, including which characters
 * use the file as a default or override image, and which messages have attachments
 * linking to the file.
 */

import { logger } from '@/lib/logger';
import { getRepositories, type RepositoryContainer } from '@/lib/repositories/factory';
import { getErrorMessage } from '@/lib/error-utils';

export interface FileAssociation {
  characters: { id: string; name: string; usage: 'default' | 'override' }[];
  messages: { chatId: string; chatName: string; messageId: string }[];
}

/**
 * Get all associations for a file (characters using it, messages referencing it)
 *
 * @param fileId - The ids a reference to the file may hold: its `files.id`
 *   and, from 4.17, the link id the row records (`mountLinkId`)
 * @param linkedTo - Array of entity IDs that reference this file
 * @param repos - Repositories for database access
 * @returns FileAssociation object with characters and messages arrays
 *
 * @example
 * ```typescript
 * const associations = await getFileAssociations(fileId, file.linkedTo, repos, userId);
 * console.log(associations.characters); // [{ id, name, usage }...]
 * console.log(associations.messages); // [{ chatId, chatName, messageId }...]
 * ```
 */
export async function getFileAssociations(
  fileIds: string | readonly string[],
  linkedTo: string[],
  repos: RepositoryContainer
): Promise<FileAssociation> {
  const refIds = Array.from(new Set(typeof fileIds === 'string' ? [fileIds] : fileIds));
  const fileId = refIds.join(',');
  logger.debug('Resolving file associations', { context: 'getFileAssociations', fileId, linkedToCount: linkedTo.length });
  // Log the start of the operation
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

  // Add override image characters (update usage if already present)
  for (const char of overrideImageCharacters) {
    if (characterMap.has(char.id)) {
      // Character appears in both - keep default as primary usage
      // or could mark as both, but spec says deduplicate by id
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
  // For each ID in linkedTo, check if it's a message in any chat
  // Get all user's chats
  const chats = await repos.chats.findAll();
  // For each chat, get messages and check for matching attachments
  // linkedTo can contain either chatId or messageId, so we check both:
  // 1. If chatId is in linkedTo, check all messages in that chat for this file
  // 2. If messageId is in linkedTo, check if that message has this file
  for (const chat of chats) {
    try {
      const chatInLinkedTo = linkedTo.includes(chat.id);
      const messages = await repos.chats.getMessages(chat.id);
      // Check each message for file attachment
      for (const message of messages) {
        // Only process actual messages (not system events)
        if (message.type !== 'message') {
          continue;
        }

        // Check if the file is in the message's attachments
        if (message.attachments?.some(id => refIds.includes(id))) {
          // Match if: chatId is in linkedTo OR messageId is in linkedTo
          if (chatInLinkedTo || linkedTo.includes(message.id)) {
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
  return result;
}
