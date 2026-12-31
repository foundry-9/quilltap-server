/**
 * Conversation Summary Title Sync (startup self-heal)
 *
 * A conversation's summary file in each participant's vault
 * (`Conversation Summaries/<title>.md`) is named, and its frontmatter
 * `conversationTitle` stamped, from the chat's title *at the fold that wrote
 * it*. Chats get retitled all the time (the automatic title check, the
 * context-summary fold, a hand rename), so between folds the file drifts: the
 * name in the vault and the title recall reports for "relevant past
 * conversations" both name a scene the chat has since left behind.
 *
 * The file's identity is its frontmatter `conversationId`, never its name, so
 * this pass can always find the chat again. On every boot it walks each live
 * character vault's summary folder and, for each file whose chat still exists:
 *
 *   - renames the file to the chat's current title (the same name rule the
 *     writer uses — {@link summaryFileName}, falling back to
 *     {@link disambiguatedSummaryFileName} when another conversation holds the
 *     name). A rename moves the link row only, so chunks and embeddings stay,
 *     and a document a chat has open on the file follows it to the new name.
 *   - rewrites the frontmatter `conversationTitle` when it differs. The write
 *     re-chunks the file and queues its embedding again; frontmatter is stripped
 *     before chunking, so the vectors come back the same, but the document layer
 *     has no "frontmatter-only" write and this is the price of keeping one door.
 *
 * Each file is read, renamed and rewritten under the summary writer's own lock
 * (`oneChangePerVault`), with the title read there too, and the rewrite is refused
 * when somebody else has saved the file since: old text is never put back.
 *
 * Nothing else in the file changes (`updatedAt` stays the fold's). Files whose
 * chat is gone are left alone — the chat-delete sweep owns those. A file whose
 * frontmatter cannot be read is left alone too, and counted as an error. Archived
 * characters are skipped, as the writer skips them (their summaries are packed
 * in the archive bundle). A no-op on an instance whose files already match.
 *
 * Runs in the parent (the sole DB writer), chained after the vault backfill in
 * the `character-vault-backfill` start-up phase so every vault exists before
 * it is walked.
 *
 * @module startup/sync-conversation-summary-titles
 */

import { storeTakesWrites } from '@/lib/mount-index/store-write-guard';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { getRepositories } from '@/lib/repositories/factory';
import {
  SUMMARIES_FOLDER,
  oneChangePerVault,
  summaryFileName,
  disambiguatedSummaryFileName,
} from '@/lib/file-storage/conversation-summary-vault-bridge';
import {
  listDatabaseFiles,
  readDatabaseDocument,
  writeDatabaseDocument,
  moveDatabaseDocument,
  DatabaseStoreError,
} from '@/lib/mount-index/database-store';
import { isNameTakenInStore } from '@/lib/mount-index/vault-projection';
import { sweepChatDocumentsAfterMove } from '@/lib/documents/core';
import { FrontmatterUnreadableError, isBrokenFrontmatter, readFrontmatter, updateFrontmatterInContent } from '@/lib/doc-edit/markdown-parser';
import { getErrorMessage } from '@/lib/error-utils';
import { forEachRow } from '@/lib/utils/for-each-row';

const logger = createServiceLogger('Startup:ConversationSummaryTitleSync');

export interface ConversationSummaryTitleSyncResult {
  vaults: number;
  files: number;
  renamed: number;
  retitled: number;
  /** Files whose chat no longer exists (left alone). */
  orphaned: number;
  errors: number;
}

/** Case-insensitive path equality, the database store's NOCASE rule. */
function samePath(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * Pick the path a summary file should live at, given the chat's current title.
 * Returns the current path when it is already right, or null when both the
 * plain and the disambiguated names belong to other files or to folders.
 */
async function chooseTargetPath(
  mountPointId: string,
  currentPath: string,
  chatId: string,
  title: string,
): Promise<string | null> {
  const desired = `${SUMMARIES_FOLDER}/${summaryFileName(chatId, title)}`;
  if (currentPath === desired) return currentPath;
  // A case-only difference is a legal rename of the same row.
  if (samePath(currentPath, desired) || !(await isNameTakenInStore(mountPointId, desired, getRepositories()))) {
    return desired;
  }

  const fallback = `${SUMMARIES_FOLDER}/${disambiguatedSummaryFileName(chatId, title)}`;
  if (currentPath === fallback) return currentPath;
  if (samePath(currentPath, fallback) || !(await isNameTakenInStore(mountPointId, fallback, getRepositories()))) {
    return fallback;
  }
  return null;
}

/** The document at a path, or null when there is none. A read that fails throws. */
async function readIfThere(mountPointId: string, relativePath: string): Promise<{ content: string; mtime: number } | null> {
  try {
    return await withStrictRepositoryFailures(() => readDatabaseDocument(mountPointId, relativePath));
  } catch (error) {
    if (error instanceof DatabaseStoreError && error.code === 'NOT_FOUND') return null;
    throw error;
  }
}

export async function syncConversationSummaryTitles(): Promise<ConversationSummaryTitleSyncResult> {
  const result: ConversationSummaryTitleSyncResult = {
    vaults: 0,
    files: 0,
    renamed: 0,
    retitled: 0,
    orphaned: 0,
    errors: 0,
  };

  const repos = getRepositories();
  const characters = await repos.characters.findAllRaw();

  // Read for each file and not kept: a chat may be retitled while the vaults are walked.
  const currentTitle = async (chatId: string): Promise<string | null> => {
    try {
      const chat = await repos.chats.findById(chatId);
      return chat && typeof chat.title === 'string' && chat.title.trim() ? chat.title : null;
    } catch (error) {
      logger.debug('Could not read chat for summary title sync', {
        chatId,
        error: getErrorMessage(error),
      });
      return null;
    }
  };

  await forEachRow(characters, async (character) => {
    if (character.archivedAt || !character.characterDocumentMountPointId) return;

    let mountPointId: string;
    try {
      const mp = await repos.docMountPoints.findById(character.characterDocumentMountPointId);
      if (!mp || mp.mountType !== 'database' || mp.storeType !== 'character') return;
      mountPointId = mp.id;
      if (!(await storeTakesWrites(mountPointId, 'startup.syncConversationSummaryTitles'))) {
        logger.debug('The summaries of a vault that takes no write keep their names until a later start', { characterId: character.id, mountPointId });
        return;
      }
    } catch (error) {
      result.errors++;
      logger.warn('Could not resolve character vault for summary title sync', {
        characterId: character.id,
        error: getErrorMessage(error),
      });
      return;
    }

    let entries;
    try {
      entries = await listDatabaseFiles(mountPointId, { folder: SUMMARIES_FOLDER });
    } catch (error) {
      result.errors++;
      logger.warn('Could not list conversation summaries in vault', {
        characterId: character.id,
        mountPointId,
        error: getErrorMessage(error),
      });
      return;
    }

    const files = entries.filter(
      (e) => e.kind !== 'folder' && e.relativePath.toLowerCase().endsWith('.md'),
    );
    if (files.length === 0) return;
    result.vaults++;

    await forEachRow(files, async (entry) => {
      result.files++;
      try {
        await oneChangePerVault(mountPointId, async () => {
          const stored = await readIfThere(mountPointId, entry.relativePath);
          if (!stored) {
            logger.debug('A conversation summary was renamed or removed since the folder was listed', { mountPointId, path: entry.relativePath });
            return;
          }
          const { content, mtime } = stored;
          const read = readFrontmatter(content);
          // Which conversation it belongs to cannot be read; counted below.
          if (isBrokenFrontmatter(read)) throw new FrontmatterUnreadableError(read);
          const data = read.kind === 'block' ? read.data : null;
          const chatId = data && typeof data.conversationId === 'string' ? data.conversationId : null;
          if (!chatId) return;

          const title = await currentTitle(chatId);
          if (!title) {
            result.orphaned++;
            return;
          }

          let path = entry.relativePath;
          const target = await chooseTargetPath(mountPointId, path, chatId, title);
          if (target === null) {
            logger.warn('Both summary file names are taken by other files or folders; leaving name as is', {
              characterId: character.id,
              chatId,
              path,
            });
          } else if (target !== path) {
            await moveDatabaseDocument(mountPointId, path, target);
            // A chat may have the file open in Document Mode (#1160).
            await sweepChatDocumentsAfterMove({
              scope: 'document_store',
              mountPoint: mountPointId,
              mountPointId,
              oldFilePath: path,
              newFilePath: target,
            });
            logger.debug('Renamed conversation summary to current chat title', {
              characterId: character.id,
              chatId,
              from: path,
              to: target,
            });
            path = target;
            result.renamed++;
          }

          if (data?.conversationTitle !== title) {
            await writeDatabaseDocument(
              mountPointId,
              path,
              updateFrontmatterInContent(content, { conversationTitle: title }),
              mtime,
            );
            result.retitled++;
          }
        });
      } catch (error) {
        result.errors++;
        logger.warn('Failed to sync a conversation summary title', {
          characterId: character.id,
          mountPointId,
          path: entry.relativePath,
          error: getErrorMessage(error),
        });
      }
    });
  });

  logger.info('Conversation summary title sync complete', { ...result });
  return result;
}
