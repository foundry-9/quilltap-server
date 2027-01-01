/**
 * Projects API v1 - Chat Association Actions
 *
 * GET /api/v1/projects/[id]?action=list-chats - List project chats
 * POST /api/v1/projects/[id]?action=add-chat - Associate chat with project
 * DELETE /api/v1/projects/[id]?action=remove-chat - Remove chat from project
 */

import { exists, enrichWithDefaultImage } from '@/lib/api/middleware';
import { resolveStoredFileImage } from '@/lib/files/stored-file-ref';
import { readPagination } from '@/lib/api/query-params';
import { logger } from '@/lib/logger';
import { conflict, notFound, serverError, successResponse, type ApiResponse } from '@/lib/api/responses';
import { addChatSchema, removeChatSchema } from '@/lib/api/contract/schemas/projects';
import type { RequestContext } from '@/lib/api/middleware';
import { byChatActivityDesc } from '@/lib/chat/chat-activity';
import { getConciergeProvenance, getConciergeReason, getConciergeState } from '@/lib/concierge/chat-override';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { toError } from '@/lib/error-utils';
import { readOr } from '@/lib/database/repositories/read-or';

/**
 * List chats associated with project (paginated)
 */
export async function handleListChats(
  req: Request,
  projectId: string,
  { repos }: RequestContext
): Promise<ApiResponse> {
  try {
    const project = await repos.projects.findById(projectId);
    if (!exists(project)) {
      return notFound('Project');
    }

    // Parse pagination params
    const { limit, offset } = readPagination(req, { defaultLimit: 20, maxLimit: 200 });

    const projectChats = await withStrictRepositoryFailures(() => repos.chats.findByProjectId(projectId));

    // Newest conversational activity first — see `lib/chat/chat-activity.ts`.
    projectChats.sort(byChatActivityDesc);

    // Get total count before pagination
    const total = projectChats.length;

    // Apply pagination
    const paginatedChats = projectChats.slice(offset, offset + limit);

    // Fetch all tags for resolving tag names
    const allTags = await repos.tags.findAll();
    const tagMap = new Map(allTags.map(t => [t.id, t]));

    // Enrich with participant info and tags
    const enrichedChats = await Promise.all(
      paginatedChats.map(async (chat) => {
        const participants = await Promise.all(
          chat.participants.map(async (p: any) => {
            if (p.characterId) {
              // The row is enough: an unreadable vault must not fail the whole list.
              const char = await readOr(null, () => repos.characters.findByIdRaw(p.characterId), 'the chat is listed without one of its characters');
              if (!char) return null;

              // Fetch defaultImage if character has one
              const defaultImage = await enrichWithDefaultImage(char.defaultImageId, repos);

              return {
                id: p.id,
                name: char.name,
                defaultImage,
                tags: char.tags || [],
              };
            }
            return null;
          })
        );

        // Resolve chat tags to include tag objects with names
        const chatTags = (chat.tags || [])
          .map((tagId: string) => {
            const tag = tagMap.get(tagId);
            return tag ? { tag: { id: tag.id, name: tag.name } } : null;
          })
          .filter(Boolean);

        // Get story background if available
        let storyBackground = null;
        if (chat.storyBackgroundImageId) {
          // A link, a `files.id` through its link, or a legacy row no store
          // holds (served from the row until Phase 4 files it).
          const { storyBackgroundImageId } = chat;
          const bg = await readOr(null, () => resolveStoredFileImage(storyBackgroundImageId, repos), 'the chat is listed without its backdrop');
          if (bg) {
            storyBackground = {
              id: chat.storyBackgroundImageId,
              filepath: bg.fileUrl,
            };
          }
        }

        return {
          id: chat.id,
          title: chat.title,
          messageCount: chat.messageCount,
          participants: participants.filter(Boolean),
          tags: chatTags,
          storyBackground,
          conciergeState: getConciergeState(chat),
          conciergeSetBy: getConciergeProvenance(chat),
          conciergeReason: getConciergeReason(chat),
          dangerCategories: chat.dangerCategories ?? [],
          lastMessageAt: chat.lastMessageAt ?? null,
          updatedAt: chat.updatedAt,
          createdAt: chat.createdAt,
        };
      })
    );

    return successResponse({
      chats: enrichedChats,
      pagination: {
        total,
        offset,
        limit,
        hasMore: offset + enrichedChats.length < total,
      },
    });
  } catch (error) {
    logger.error('[Projects v1] Error listing project chats', { projectId }, toError(error));
    return serverError('Failed to list chats');
  }
}

/**
 * Associate chat with project
 */
export async function handleAddChat(
  req: Request,
  projectId: string,
  { repos }: RequestContext
): Promise<ApiResponse> {
  const project = await repos.projects.findById(projectId);
  if (!exists(project)) {
    return notFound('Project');
  }

  const body = await req.json();
  const { chatId } = addChatSchema.parse(body);

  // Check chat exists and is owned by user
  const chat = await repos.chats.findById(chatId);
  if (!chat) {
    return notFound('Chat');
  }

  // Associate chat with project
  if (!(await repos.chats.update(chatId, { projectId }))) return notFound('Chat');

  logger.info('[Projects v1] Chat added to project', { projectId, chatId });

  return successResponse({ success: true });
}

/**
 * Remove chat from project
 */
export async function handleRemoveChat(
  req: Request,
  projectId: string,
  { repos }: RequestContext
): Promise<ApiResponse> {
  const project = await repos.projects.findById(projectId);
  if (!exists(project)) {
    return notFound('Project');
  }

  const body = await req.json();
  const { chatId } = removeChatSchema.parse(body);

  // A page may show a chat that has since been moved: what is taken out is this
  // project's chat and no other's. A failed read is not "no such chat".
  const chat = await withStrictRepositoryFailures(() => repos.chats.findById(chatId));
  if (!chat) return notFound('Chat');
  if (chat.projectId !== projectId) {
    logger.debug('[Projects v1] Chat is not in this project; left where it is', { projectId, chatId, inProject: chat.projectId ?? null });
    return conflict('That chat is not in this project');
  }

  if (!(await repos.chats.update(chatId, { projectId: null }))) return notFound('Chat');

  logger.info('[Projects v1] Chat removed from project', { projectId, chatId });

  return successResponse({ success: true });
}
