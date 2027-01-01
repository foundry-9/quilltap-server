/**
 * LLM Logs API v1 - Collection Endpoint
 *
 * Consolidated REST API for LLM logging operations.
 *
 * GET /api/v1/llm-logs - List LLM logs with filters
 *   Query params:
 *   - messageId: Filter by message ID
 *   - chatId: Filter by chat ID
 *   - characterId: Filter by character ID
 *   - type: Filter by log type
 *   - standalone: Set to 'true' for logs without entity associations
 *   - includeMessages: Set to 'true' with chatId to include logs linked via message IDs
 *   - limit: Max results (default 50, max 100; default 500, max 500 when includeMessages=true)
 *   - offset: Pagination offset
 *
 * The list is newest first, and `total` counts the whole listing, not the page.
 */

import { requestUrl } from '@/lib/api/request-url';
import { createContextHandler } from '@/lib/api/middleware';
import { successResponse, badRequest, serverError, notFound } from '@/lib/api/responses';
import type { LLMLogListResponse } from '@/lib/api/contract/responses/llm-logs';
import { logger } from '@/lib/logger';
import { readPagination } from '@/lib/api/query-params';
import type { LLMLogType } from '@/lib/schemas/types';
import type { LLMLogListScope } from '@/lib/database/repositories/llm-logs.repository';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { toError } from '@/lib/error-utils';

export const GET = createContextHandler(async (req, { repos }) => {
  try {
    const { searchParams } = requestUrl(req);
    const messageId = searchParams.get('messageId');
    const chatId = searchParams.get('chatId');
    const characterId = searchParams.get('characterId');
    const type = searchParams.get('type') as LLMLogType | null;
    const standalone = searchParams.get('standalone') === 'true';
    const includeMessagesParam = searchParams.get('includeMessages') === 'true';
    const { limit, offset } = readPagination(req, {
      defaultLimit: includeMessagesParam ? 500 : 50,
      maxLimit: includeMessagesParam ? 500 : 100,
    });
    let logs;
    let listScope: LLMLogListScope | null = null;

    // Filter by specific entity
    if (messageId) {
      logs = await repos.llmLogs.findByMessageId(messageId);
    } else if (chatId) {
      // Verify chat ownership first
      const chat = await repos.chats.findById(chatId);
      if (!chat) {
        return notFound('Chat');
      }

      if (includeMessagesParam) {
        const messageIds = await repos.chats.findMessageIds(chatId);
        const scope: LLMLogListScope = { kind: 'chatWithMessages', chatId, messageIds };
        // A page or a total that cannot be read is a failure, not a shorter list.
        const { page, total } = await withStrictRepositoryFailures(async () => ({
          page: await repos.llmLogs.findPage(scope, limit, offset),
          total: await repos.llmLogs.countByScope(scope),
        }));
        logger.debug('[LLM Logs API] Listed the logs of a chat and its messages', {
          chatId, messages: messageIds.length, limit, offset, rows: page.length, total,
        });
        return successResponse<LLMLogListResponse>({ logs: page, count: page.length, total, limit, offset });
      } else {
        listScope = { kind: 'chat', chatId };
        logs = await repos.llmLogs.findPage(listScope, limit, offset);
      }
    } else if (characterId) {
      // Verify character ownership first
      const character = await repos.characters.findById(characterId);
      if (!character) {
        return notFound('Character');
      }
      listScope = { kind: 'character', characterId };
      logs = await repos.llmLogs.findPage(listScope, limit, offset);
    } else if (standalone) {
      listScope = { kind: 'standalone' };
      logs = await repos.llmLogs.findStandalone(limit, offset);
    } else if (type) {
      listScope = { kind: 'type', type };
      logs = await repos.llmLogs.findByType(type, limit, offset);
    } else {
      // Default: recent logs for user
      listScope = { kind: 'recent' };
      logs = await repos.llmLogs.findRecent(limit, offset);
    }

    // The scoped listings page in SQL and count in SQL (#167). The
    // `messageId` listing returns the whole set, so page that one here.
    let totalCount: number;
    if (listScope) {
      logger.debug('[LLM Logs API] Counting scoped listing', { scope: listScope.kind, limit, offset });
      totalCount = await repos.llmLogs.countByScope(listScope);
    } else {
      totalCount = logs.length;
      logs = logs.slice(offset, offset + limit);
    }

    return successResponse<LLMLogListResponse>({
      logs,
      count: logs.length,
      total: totalCount,
      limit,
      offset,
    });
  } catch (error) {
    logger.error('[LLM Logs API] Error listing logs', toError(error));
    return serverError('Failed to list LLM logs');
  }
});
