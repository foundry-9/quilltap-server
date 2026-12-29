/**
 * Search and Replace Service
 *
 * Business logic for searching and replacing text across
 * chat messages and memories.
 */

import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { getRepositories } from '@/lib/repositories/factory';
import type { MemoryEditPatch } from '@/lib/memory/admission';
import { logger } from '@/lib/logger';
import { forEachRow } from '@/lib/utils/for-each-row';
import { createTextMatcher } from './text-matcher';
import { planMemoryRewrite } from './memory-plan';
import { embeddingStopNote, rewriteMemories } from './memory-rewrite';
import { PartialMessageReplaceError, partialReplaceNote } from './message-plan';
import { replaceInChatMessages } from './replace-chat-messages';
import { withScopedReplace } from './run-lock';
import type { ChatMetadata, Memory } from '@/lib/schemas/types';
import type {
  SearchReplaceScope,
  SearchReplaceRequest,
  SearchReplacePreview,
  SearchReplaceResult,
} from './types';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';

/**
 * The fields of one memory a search and replace would rewrite: content,
 * summary and keywords. Null when the search text appears in none of them.
 * An exact, case-sensitive match; the plan itself is `planMemoryRewrite`,
 * shared with the Library's global tool.
 */
export function planMemoryReplacement(
  memory: Pick<Memory, 'content' | 'summary' | 'keywords'>,
  searchText: string,
  replaceText: string
): MemoryEditPatch | null {
  if (!searchText) return null;
  return planMemoryRewrite(memory, createTextMatcher(searchText, replaceText))?.patch ?? null;
}

/**
 * The chats a scope covers.
 *
 * @throws when they cannot be read: that is not a scope with no chats
 */
function getChatIdsForScope(scope: SearchReplaceScope): Promise<string[]> {
  return withStrictRepositoryFailures(() => readChatIds(scope));
}

async function readChatIds(
  scope: SearchReplaceScope
): Promise<string[]> {
  const repos = getRepositories();

  switch (scope.type) {
    case 'chat':
      const chat = await repos.chats.findById(scope.chatId);
      if (!chat) {
        logger.warn('Chat not found', {
          chatId: scope.chatId,
        });
        return [];
      }
      return [scope.chatId];

    case 'character':
      // Get all chats where character is a participant
      const characterChats = await repos.chats.findByCharacterId(scope.characterId);
      return characterChats.map((c: ChatMetadata) => c.id);

    default:
      logger.error('Unknown scope type', { scope });
      return [];
  }
}

/**
 * Get memory query criteria based on scope
 */
function getMemoryQueryForScope(scope: SearchReplaceScope): {
  characterId: string | null;
  chatId: string | null;
} {
  switch (scope.type) {
    case 'chat':
      return { characterId: null, chatId: scope.chatId };
    case 'character':
      return { characterId: scope.characterId, chatId: null };
    default:
      return { characterId: null, chatId: null };
  }
}

/**
 * Get preview counts for a search/replace operation
 *
 * @throws when something it would count cannot be read
 */
export function getSearchReplacePreview(
  request: SearchReplaceRequest
): Promise<SearchReplacePreview> {
  return withStrictRepositoryFailures(() => countMatches(request));
}

async function countMatches(
  request: SearchReplaceRequest
): Promise<SearchReplacePreview> {
  const repos = getRepositories();
  let messageMatches = 0;
  let memoryMatches = 0;
  let affectedChats = 0;
  let affectedMemories = 0;

  try {
    // Count message matches
    if (request.includeMessages) {
      const chatIds = await getChatIdsForScope(request.scope);
      await forEachRow(chatIds, async (chatId) => {
        const count = await repos.chats.countMessagesWithText(chatId, request.searchText);
        if (count > 0) {
          messageMatches += count;
          affectedChats++;
        }
      });
    }

    // Count memory matches: the rows the replacement will change. The read is
    // a case-folding prefilter and the replacement is case-sensitive, so the
    // rows are counted through the same plan the execution applies.
    if (request.includeMemories) {
      const memoryQuery = getMemoryQueryForScope(request.scope);
      const candidates = await repos.memories.findMemoriesWithText(
        memoryQuery.characterId,
        memoryQuery.chatId,
        request.searchText
      );
      let count = 0;
      await forEachRow(candidates, (memory: Memory) => {
        if (planMemoryReplacement(memory, request.searchText, request.replaceText) !== null) count++;
      });
      logger.debug('Search/replace preview counted memories', {
        candidates: candidates.length,
        willChange: count,
      });
      memoryMatches = count;
      affectedMemories = count;
    }

    const preview = {
      messageMatches,
      memoryMatches,
      affectedChats,
      affectedMemories,
    };
    return preview;
  } catch (error) {
    logger.error('Error getting search/replace preview', {
      error: getErrorMessage(error),
    });
    throw error;
  }
}

/**
 * Execute search and replace operation. Runs under the shared run lock, so
 * it never overlaps the Library's instance-wide replace (#441).
 *
 * @throws ReplaceInProgressError while the Library's replace is running
 */
export async function executeSearchReplace(
  request: SearchReplaceRequest,
  userId: string,
  onProgress?: (phase: string, current: number, total: number) => void
): Promise<SearchReplaceResult> {
  return withScopedReplace(() => runScopedReplace(request, userId, onProgress));
}

async function runScopedReplace(
  request: SearchReplaceRequest,
  userId: string,
  onProgress?: (phase: string, current: number, total: number) => void
): Promise<SearchReplaceResult> {
  logger.info('Executing search/replace', {
    scope: request.scope,
    searchTextLength: request.searchText.length,
    replaceTextLength: request.replaceText.length,
    includeMessages: request.includeMessages,
    includeMemories: request.includeMemories,
  });

  const repos = getRepositories();
  const matcher = createTextMatcher(request.searchText, request.replaceText);
  let messagesUpdated = 0;
  let memoriesUpdated = 0;
  let chatsAffected = 0;
  const errors: string[] = [];

  try {
    // Process messages
    if (request.includeMessages) {
      const chatIds = await getChatIdsForScope(request.scope);
      await forEachRow(chatIds, async (chatId, i) => {
        onProgress?.('Updating messages', i + 1, chatIds.length);

        try {
          // The shared door: rewrites the rows and queues the archive render
          // that brings the chat's chunks and embeddings up to date.
          const { messagesUpdated: updated } = await replaceInChatMessages(chatId, matcher);
          if (updated > 0) {
            messagesUpdated += updated;
            chatsAffected++;
          }
        } catch (error) {
          // The rows written before the failure stay written, so they count (#1078).
          const updated = error instanceof PartialMessageReplaceError ? error.messagesUpdated : 0;
          if (updated > 0) {
            messagesUpdated += updated;
            chatsAffected++;
          }
          logger.error('Failed to update messages in a chat', { chatId, messagesUpdated: updated, error: getErrorMessage(error) });
          errors.push(`Failed to update messages in chat ${chatId}: ${publicErrorMessage(error)}${partialReplaceNote(error)}`);
        }
      });
    }

    // Process memories
    if (request.includeMemories) {
      const memoryQuery = getMemoryQueryForScope(request.scope);
      const memoriesToUpdate = await repos.memories.findMemoriesWithText(
        memoryQuery.characterId,
        memoryQuery.chatId,
        request.searchText
      );
      // The shared loop: each row goes through updateMemory, and the run
      // stops early when the embedding provider is not answering.
      const run = await rewriteMemories(memoriesToUpdate, matcher, userId, (event, position, planned) => {
        onProgress?.('Updating memories', position, planned);
        switch (event.kind) {
          case 'changed':
            memoriesUpdated++;
            break;
          case 'embedding-failed':
            errors.push(`Memory ${event.memory.id} left unchanged: its new text could not be embedded (${event.message})`);
            break;
          case 'error':
            errors.push(`Failed to update memory ${event.memory.id}: ${event.message}`);
            break;
          case 'refused':
          case 'gone':
            break;
        }
      });
      if (run.stoppedForEmbedding) errors.push(embeddingStopNote(run));
    }

    const result: SearchReplaceResult = {
      messagesUpdated,
      memoriesUpdated,
      chatsAffected,
      errors,
    };

    logger.info('Search/replace execution complete', result);
    return result;
  } catch (error) {
    logger.error('Error executing search/replace', {
      error: getErrorMessage(error),
    });
    throw error;
  }
}
