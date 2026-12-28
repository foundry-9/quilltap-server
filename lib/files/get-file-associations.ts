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
 *
 * The answer decides whether a file is deleted, so a read that fails throws:
 * "nothing uses it" always means that everything was asked and answered.
 */

import { logger } from '@/lib/logger';
import type { CharacterPictureUse } from '@/lib/database/repositories/characters.repository';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import type { RepositoryContainer } from '@/lib/repositories/factory';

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
  opts: FileAssociationOptions = {}
): Promise<FileAssociation> {
  const refIds = Array.from(new Set(typeof fileIds === 'string' ? [fileIds] : fileIds)).filter(Boolean);
  // Strict: a file is deleted when nothing uses it, so a failed read must throw.
  return withStrictRepositoryFailures(async () => {
    const subjects = opts.subjects ?? Array.from((await repos.docMountLinkMeta.findSubjectsByLinkIds(refIds)).values()).flat();
    const result: FileAssociation = {
      characters: charactersOf(await repos.characters.findPictureUsers(refIds)),
      messages: await messagesCarrying(new Set(refIds), new Set(subjects), repos),
    };
    logger.debug('Resolved file associations', {
      context: 'getFileAssociations',
      fileId: refIds.join(','),
      subjectCount: subjects.length,
      subjectsFrom: opts.subjects ? 'row' : 'link',
      characters: result.characters.length,
      messages: result.messages.length,
    });
    return result;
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

/** The messages whose attachments name the file and whose chat, or which themselves, are among its subjects. */
async function messagesCarrying(
  refIds: ReadonlySet<string>,
  subjects: ReadonlySet<string>,
  repos: RepositoryContainer,
): Promise<FileAssociation['messages']> {
  const found: FileAssociation['messages'] = [];
  if (subjects.size === 0) return found;
  for (const chat of await repos.chats.findAll()) {
    const chatIsSubject = subjects.has(chat.id);
    for (const message of await repos.chats.getMessages(chat.id)) {
      // Only actual messages (not system events)
      if (message.type !== 'message' || !message.attachments?.some(id => refIds.has(id))) continue;
      if (chatIsSubject || subjects.has(message.id)) {
        found.push({ chatId: chat.id, chatName: chat.title, messageId: message.id });
      }
    }
  }
  return found;
}
