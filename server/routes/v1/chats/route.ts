/**
 * Chats API v1 - Collection Endpoint
 *
 * GET  /api/v1/chats                          - List the operator's chats
 *      ?includeAutonomous=true                 - also every autonomous room
 *      ?q=<text>                               - only chats whose title contains the text (case-insensitive)
 * GET  /api/v1/chats?action=casting-defaults  - The defaults a prospective cast would get
 * GET  /api/v1/chats?action=existing&ids=a,b  - Which of these chat ids exist, and their titles
 * POST /api/v1/chats                          - Cast a chat (it opens when the Salon opens it)
 * POST /api/v1/chats?action=import            - Import a SillyTavern chat
 *
 * Casting is `castChat` (`lib/chat/opening/cast.ts`); the opening — dressing,
 * packing, the staff's posts and the greeting — is `runOpening`
 * (`lib/chat/opening/run.ts`), started by the Salon, an autonomous room's run
 * start, or `POST /api/v1/chats/[id]?action=open`.
 */

import { requestUrl } from '@/lib/api/request-url';
import { createContextHandler, type RequestContext } from '@/lib/api/middleware';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { readPagination } from '@/lib/api/query-params';
import { logger } from '@/lib/logger';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';
import { notFound, badRequest, serverError, successResponse, created, errorResponse } from '@/lib/api/responses';
import {
  enrichParticipantSummary,
  enrichChatsForList,
  filterChatsByExcludedTags,
  cleanEnrichedChats,
} from '@/lib/services/chat-enrichment.service';
import type { ChatListResponse } from '@/lib/api/contract/responses/chats';
import {
  importMultiCharacterChat,
  importLegacyChat,
  type MultiCharacterImportOptions,
  type LegacyImportOptions,
} from '@/lib/import/sillytavern-import-service';
import { castChat } from '@/lib/chat/opening/cast';
import { createChatSchema, castingDefaultsQuerySchema } from '@/lib/chat/opening/schema';
import {
  CastingProjectNotFoundError,
  resolveCastingDefaults,
  type CastingSeat,
} from '@/lib/chat/opening/defaults';
import { API } from '@/lib/api/contract';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import type { ExistingChatsAnswer } from '@/lib/workspace/dead-chat-tabs';

// ============================================================================
// Handler Functions
// ============================================================================

/**
 * List chats
 */
async function handleList(req: Request, context: RequestContext) {
  const { repos } = context;

  try {
    const { searchParams } = requestUrl(req);
    const excludeTagIdsParam = searchParams.get('excludeTagIds');
    const limitParam = searchParams.get('limit');
    const includeAutonomous = searchParams.get('includeAutonomous') === 'true';
    // Title search (the Brahma Console's conversation picker, among others).
    const titleQuery = (searchParams.get('q') ?? '').trim().toLocaleLowerCase();
    const excludeTagIds = excludeTagIdsParam ? excludeTagIdsParam.split(',').filter(Boolean) : [];
    const limit = limitParam ? readPagination(req, { defaultLimit: 50, maxLimit: 1000 }).limit : undefined;
    const allChatMetadata = await withStrictRepositoryFailures(() => repos.chats.findAll());
    // Default Salon listing: salon chats only (no help, no autonomous unless asked).
    // Autonomous rooms with per-room runVisibility = 'household' | 'open' are
    // visible regardless of the includeAutonomous flag (per-room override
    // wins over the user-level visibility default).
    const chatMetadata = allChatMetadata.filter((c: any) => {
      if (!c.chatType || c.chatType === 'salon') return true;
      if (c.chatType === 'autonomous') {
        if (includeAutonomous) return true;
        if (c.runVisibility === 'household' || c.runVisibility === 'open') return true;
        return false;
      }
      return false;
    }).filter((c: any) => !titleQuery || String(c.title ?? '').toLocaleLowerCase().includes(titleQuery));
    if (titleQuery) {
      logger.debug('[Chats v1] Title search', { q: titleQuery, matches: chatMetadata.length });
    }
    const enrichedChats = await enrichChatsForList(chatMetadata, repos);
    // A chat cast but not yet opened says so, so the list can show it.
    const unopened = await repos.chats.findUnopenedChatStates();
    let filteredChats = filterChatsByExcludedTags(enrichedChats, excludeTagIds);

    if (limit && limit > 0) {
      filteredChats = filteredChats.slice(0, limit);
    }

    const result = cleanEnrichedChats(filteredChats).map((chat) => ({
      ...chat,
      openingState: unopened.get(chat.id) ?? 'done',
    }));

    return successResponse<ChatListResponse>({ chats: result });
  } catch (error) {
    logger.error('[Chats v1] Error listing chats', {}, toError(error));
    return serverError('Failed to fetch chats');
  }
}

/**
 * Cast a chat. Returns as soon as the row exists, `openingState: 'pending'`.
 */
async function handleCreate(req: Request, context: RequestContext) {
  const { user, repos } = context;
  const input = createChatSchema.parse(await req.json());

  const result = await castChat(input, { userId: user.id, repos });
  if (!result.ok) {
    return result.refusal.status === 404
      ? errorResponse(result.refusal.message, 404)
      : badRequest(result.refusal.message);
  }

  const participants = await Promise.all(
    result.chat.participants.map((p) => enrichParticipantSummary(p, repos))
  );
  return created({ chat: { ...result.chat, openingState: 'pending', participants } });
}

/**
 * The defaults a prospective cast would get — what the New Chat dialog shows
 * before the operator changes anything. Casting resolves the same way.
 */
async function handleCastingDefaults(req: Request, context: RequestContext) {
  const { user, repos } = context;
  const parsed = castingDefaultsQuerySchema.safeParse(Object.fromEntries(requestUrl(req).searchParams));
  if (!parsed.success) {
    return badRequest('characterIds is required (comma-separated character ids)');
  }
  const query = parsed.data;
  try {
    const userCharacterIds = new Set(query.userCharacterIds);
    const seats: CastingSeat[] = [];
    for (const characterId of query.characterIds) {
      const character = await repos.characters.findById(characterId);
      if (!character) return notFound('Character');
      seats.push({ character, controlledBy: userCharacterIds.has(characterId) ? 'user' : 'llm' });
    }
    if (query.continuationFromChatId && !(await repos.chats.findById(query.continuationFromChatId))) {
      return notFound('Source chat');
    }
    const defaults = await resolveCastingDefaults({
      repos,
      userId: user.id,
      seats,
      projectId: query.projectId ?? null,
      continuationFromChatId: query.continuationFromChatId ?? null,
      chatType: query.chatType,
    });
    return successResponse({ defaults });
  } catch (error) {
    if (error instanceof CastingProjectNotFoundError) return notFound('Project');
    logger.error('[Chats v1] Error resolving casting defaults', { error: getErrorMessage(error) }, toError(error));
    return serverError('Failed to resolve casting defaults');
  }
}

/**
 * Import chat (SillyTavern format)
 */
async function handleImport(req: Request, context: RequestContext) {
  const { user, repos } = context;

  // Read outside the try: a body that cannot be read is the middleware's 400.
  const body = await req.json();
  if (!body || typeof body !== 'object') {
    return badRequest('Chat data is required');
  }

  try {
    // Detect which mode we're in based on request body
    if (body.mappings) {
      // Multi-character mode
      if (!body.chatData || !body.mappings || body.mappings.length === 0) {
        return badRequest('Chat data and mappings are required');
      }

      const options: MultiCharacterImportOptions = {
        chatData: body.chatData,
        mappings: body.mappings,
        defaultConnectionProfileId: body.defaultConnectionProfileId,
        triggerTitleGeneration: body.triggerTitleGeneration,
        createMemories: body.createMemories,
        title: body.title,
      };

      try {
        const result = await importMultiCharacterChat(user.id, options, repos);

        return created({
          ...result.chat,
          createdEntities: result.createdEntities,
          triggerTitleGeneration: options.triggerTitleGeneration || false,
          memoryJobCount: result.memoryJobCount,
          warning: result.warning,
        });
      } catch (error) {
        const errorMessage = getErrorMessage(error);

        if (errorMessage.includes('not found') || errorMessage.includes('At least one character')) {
          return badRequest(publicErrorMessage(error));
        }

        throw error;
      }
    } else {
      // Legacy single-character mode
      if (!body.chatData || !body.characterId || !body.connectionProfileId) {
        return badRequest('Chat data, character ID, and connection profile ID are required');
      }

      const options: LegacyImportOptions = {
        chatData: body.chatData,
        characterId: body.characterId,
        connectionProfileId: body.connectionProfileId,
        title: body.title,
      };

      try {
        const result = await importLegacyChat(options, repos);

        const character = result.chat.participants.find((p) => p.type === 'CHARACTER')?.character;

        return created({
          ...result.chat,
          character,
          connectionProfile: { id: body.connectionProfileId },
        });
      } catch (error) {
        const errorMessage = getErrorMessage(error);

        if (errorMessage.includes('not found')) {
          return notFound('Resource');
        }

        throw error;
      }
    }
  } catch (error) {
    const errorMessage = getErrorMessage(error, 'Failed to import chat');
    logger.error('[Chats v1] Error importing chat', { errorMessage }, toError(error));
    return serverError(publicErrorMessage(error, 'Failed to import chat'));
  }
}

// ============================================================================
// Route Handlers
// ============================================================================

/** The most ids one `?action=existing` call checks. */
const MAX_EXISTING_IDS = 200;

/**
 * Which of `?ids=` (comma-separated) are chats that exist, and what each is
 * called. The workspace asks after restoring its saved tabs: it drops a tab
 * whose chat is gone (#663) and names the rest, opened yet or not (#995).
 */
async function handleExisting(req: Request, context: RequestContext) {
  const ids = [...new Set((requestUrl(req).searchParams.get('ids') ?? '').split(',').map((s) => s.trim()).filter(Boolean))]
  if (ids.length > MAX_EXISTING_IDS) {
    return badRequest(`At most ${MAX_EXISTING_IDS} chat ids at a time`);
  }
  try {
    const found = await Promise.all(ids.map((id) => context.repos.chats.findById(id)));
    const existing = ids.filter((_, i) => found[i]);
    const titles = Object.fromEntries(ids.flatMap((id, i) => (found[i] ? [[id, found[i].title]] : [])));
    logger.debug('[Chats v1] Checked which chats exist', { asked: ids.length, existing: existing.length });
    return successResponse({ ids: existing, titles } satisfies ExistingChatsAnswer);
  } catch (error) {
    logger.error('[Chats v1] Error checking which chats exist', { asked: ids.length }, toError(error));
    return serverError('Failed to check chats');
  }
}

/**
 * GET /api/v1/chats - List, or `?action=casting-defaults` / `?action=existing`
 */
export const GET = createContextHandler(async (req, context) =>
  dispatchAction(
    req,
    API['/api/v1/chats'].GET,
    { 'casting-defaults': () => handleCastingDefaults(req, context), existing: () => handleExisting(req, context) },
    () => handleList(req, context),
  )
);

/**
 * POST /api/v1/chats - Action dispatch or create
 */
export const POST = createContextHandler(async (req, context) =>
  dispatchAction(req, API['/api/v1/chats'].POST, { import: () => handleImport(req, context) }, () => handleCreate(req, context))
);
