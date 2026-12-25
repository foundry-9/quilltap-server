/**
 * UI API v1 - Global Search Endpoint
 *
 * GET /api/v1/ui/search?q=query - Global search across entities
 *
 * Query parameters:
 * - q: search query (required, min 2 chars)
 * - types: comma-separated list of types to search (optional, defaults to all):
 *   chats, characters, documents, tags, messages, memories
 * - perType: results per type (optional, default 5, clamped to 1–50)
 * - offset: results of the one requested type to skip (optional, default 0);
 *   allowed only when exactly one type is searched, else 400
 *
 * Returns a SearchResponse (lib/schemas/search.types.ts): one group per type
 * with at least one match, in ALL_SEARCH_TYPES order, each holding its best
 * `perType` results (name and title hits before body hits, then newest
 * first), its total and whether more follow; plus `totalCount` and
 * `countsByType` over the whole match set.
 */

import { truncateText } from '@/lib/utils/truncate-text'
import { createContextHandler } from '@/lib/api/middleware';
import { logger } from '@/lib/logger';
import {
  badRequest,
  serverError,
  successResponse,
} from '@/lib/api/responses';
import type { SearchGroup, SearchResponse, SearchResult, SearchType, MatchPriority } from '@/lib/schemas/search.types';
import {
  ALL_SEARCH_TYPES,
  SEARCH_PER_TYPE_MAX,
  SEARCH_PER_TYPE_PREVIEW,
} from '@/lib/schemas/search.types';
import { searchDocumentText } from '@/lib/mount-index/document-text-search';
import { createSnippet } from '@/lib/database/repositories/fts-snippet';
import { isListedInGlobalSearch } from '@/lib/schemas/chat.types';
import { toError } from '@/lib/error-utils'
import { requestUrl } from '@/lib/api/request-url';

/**
 * Accepted `types` values — the same ordered list the dialog renders chips
 * from, so the two can't drift.
 */
const VALID_TYPES: SearchType[] = ALL_SEARCH_TYPES;

/**
 * Documents matched before the scan short-circuits. Matches the message
 * branch's cap; the route paginates over the merged result set.
 */
const DOCUMENT_SEARCH_LIMIT = 100;

/**
 * How closely one field matched the query — the one ranking rule for every
 * type the route matches itself (documents bring their own 0/1/2 from
 * `searchDocumentText`, on the same scale).
 *
 * A `name` field (a chat title, a character or tag name) ranks 0
 * when it is the query and 1 when it contains it. A `body` field (a
 * description, message or memory summary) ranks 2 when
 * it contains the query and 3 when it matched by token only, as a message
 * search hit can without the literal phrase. Case is ignored.
 */
function rankMatch(field: 'name' | 'body', value: string, query: string): MatchPriority {
  const lowerValue = value.toLowerCase();
  const lowerQuery = query.toLowerCase();
  const contains = lowerValue.includes(lowerQuery);

  if (field === 'name') {
    if (lowerValue === lowerQuery) return 0;
    return contains ? 1 : 3;
  }
  return contains ? 2 : 3;
}

/** Best match first, then the most recently updated. */
function compareResults(a: SearchResult, b: SearchResult): number {
  if (a.matchPriority !== b.matchPriority) {
    return a.matchPriority - b.matchPriority;
  }
  return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
}

/**
 * `perType`: an integer clamped to [1, SEARCH_PER_TYPE_MAX]; missing or not a
 * number means the default.
 */
function readPerType(raw: string | null): number {
  const parsed = parseInt(raw ?? '', 10);
  if (!Number.isFinite(parsed)) return SEARCH_PER_TYPE_PREVIEW;
  return Math.min(Math.max(parsed, 1), SEARCH_PER_TYPE_MAX);
}

/** `offset`: a non-negative integer; anything else is 0. */
function readOffset(raw: string | null): number {
  const parsed = parseInt(raw ?? '', 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

// ============================================================================
// GET Handler
// ============================================================================

export const GET = createContextHandler(async (req, context) => {
  try {
    const { searchParams } = requestUrl(req);
    const query = searchParams.get('q')?.trim();
    const typesParam = searchParams.get('types');
    const perType = readPerType(searchParams.get('perType'));
    const offsetParam = searchParams.get('offset');
    const offset = readOffset(offsetParam);

    // Parse and validate types filter
    let requestedTypes: SearchType[] = VALID_TYPES;
    if (typesParam) {
      const parsedTypes = typesParam.split(',').filter((t): t is SearchType =>
        VALID_TYPES.includes(t as SearchType)
      );
      if (parsedTypes.length > 0) {
        requestedTypes = parsedTypes;
      }
    }

    if (!query) {
      return badRequest('Search query required');
    }

    if (query.length < 2) {
      return badRequest('Search query must be at least 2 characters');
    }

    // Paging is per type: an offset into several groups at once would mean a
    // different thing in each, so it is refused rather than guessed at.
    if (offsetParam !== null && requestedTypes.length !== 1) {
      return badRequest('offset is allowed only when exactly one type is searched');
    }

    logger.debug('[UI Search v1] Search requested', {
      query,
      types: requestedTypes,
      perType,
      offset,
    });

    const { repos, user } = context;
    const allResults: SearchResult[] = [];
    const lowerQuery = query.toLowerCase();

    // Search characters (if requested)
    let characters: Awaited<ReturnType<typeof repos.characters.findAll>> = [];
    if (requestedTypes.includes('characters')) {
      characters = await repos.characters.findAll();
      const matchingCharacters = characters.filter(
        (c) =>
          c.name.toLowerCase().includes(lowerQuery) ||
          c.description?.toLowerCase().includes(lowerQuery)
      );

      for (const char of matchingCharacters) {
        const nameMatch = char.name.toLowerCase().includes(lowerQuery);
        const matchedField = nameMatch ? 'name' : 'description';
        const matchedValue = nameMatch ? char.name : (char.description || '');

        allResults.push({
          id: char.id,
          type: 'characters',
          name: char.name,
          matchedField,
          matchedValue: truncateText(matchedValue, 200, { ellipsis: '' }),
          snippet: createSnippet(matchedValue, query),
          url: `/aurora/${char.id}`,
          matchPriority: rankMatch(nameMatch ? 'name' : 'body', matchedValue, query),
          createdAt: char.createdAt || new Date().toISOString(),
          updatedAt: char.updatedAt || new Date().toISOString(),
          title: char.title || null,
          isFavorite: char.isFavorite || false,
        });
      }
    } else {
      // Still need characters for chat lookups
      characters = await repos.characters.findAll();
    }

    // Load chats if needed for chat title search or message content search
    const needChats = requestedTypes.includes('chats') || requestedTypes.includes('messages');
    // Calliope's conversations belong to their theme draft, not to the list
    // of chats: neither their titles nor their messages are search results.
    const chats = needChats
      ? (await repos.chats.findAll()).filter(c => isListedInGlobalSearch(c.chatType))
      : [];

    // Build a chat lookup map for enriching message results
    const chatMap = new Map(chats.map(c => [c.id, c]));

    const characterNamesById = new Map(characters.map((c) => [c.id, c.name]));

    // The characters in a chat, in seat order and each named once. A seat's
    // own `id` is not its character's: the character is `characterId`. A
    // removed seat is no longer in the chat; an absent or silent one still is.
    const getCharacterNamesForChat = (chat: typeof chats[0]): string[] => {
      const characterIds = new Set(
        (chat.participants ?? [])
          .filter((p) => p.type === 'CHARACTER' && p.status !== 'removed')
          .map((p) => p.characterId)
      );
      return [...characterIds].flatMap((id) => characterNamesById.get(id) ?? []);
    };

    if (needChats) {
      logger.debug('[UI Search v1] Loaded chats to search and name', {
        chats: chats.length,
        characters: characterNamesById.size,
      });
    }

    // Search chats (if requested)
    if (requestedTypes.includes('chats')) {
      const matchingChats = chats.filter((c) =>
        c.title?.toLowerCase().includes(lowerQuery)
      );

      for (const chat of matchingChats) {
        allResults.push({
          id: chat.id,
          type: 'chats',
          name: chat.title || 'Untitled Chat',
          matchedField: 'title',
          matchedValue: chat.title || '',
          snippet: createSnippet(chat.title || '', query),
          url: `/salon/${chat.id}`,
          matchPriority: rankMatch('name', chat.title || '', query),
          createdAt: chat.createdAt || new Date().toISOString(),
          updatedAt: chat.updatedAt || new Date().toISOString(),
          characterNames: getCharacterNamesForChat(chat),
          messageCount: chat.messageCount || 0,
        });
      }
    }

    // Search message content (if requested)
    if (requestedTypes.includes('messages')) {
      const chatIds = chats.map(c => c.id);
      const messageMatches = await repos.chats.searchMessagesGlobal(chatIds, query, 100);

      for (const msg of messageMatches) {
        const chat = chatMap.get(msg.chatId);
        const chatTitle = chat?.title || 'Untitled Chat';
        const characterNames = chat ? getCharacterNamesForChat(chat) : [];

        allResults.push({
          id: `msg-${msg.messageId}`,
          type: 'messages',
          name: chatTitle,
          matchedField: 'content',
          matchedValue: truncateText(msg.content, 200, { ellipsis: '' }),
          snippet: createSnippet(msg.content, query, 120),
          url: `/salon/${msg.chatId}?msg=${msg.messageId}`,
          matchPriority: rankMatch('body', msg.content, query),
          createdAt: msg.createdAt || new Date().toISOString(),
          updatedAt: msg.createdAt || new Date().toISOString(),
          chatId: msg.chatId,
          chatTitle,
          characterNames,
          role: msg.role as 'USER' | 'ASSISTANT',
          messageId: msg.messageId,
        });
      }
    }

    // Search memories (if requested)
    if (requestedTypes.includes('memories')) {
      for (const character of characters) {
        const characterMemories = await repos.memories.searchByContent(character.id, query);
        for (const memory of characterMemories) {
          allResults.push({
            id: memory.id,
            type: 'memories',
            name: truncateText(memory.summary, 50, { ellipsis: '...' }),
            matchedField: 'summary',
            matchedValue: memory.summary,
            snippet: createSnippet(memory.summary, query),
            url: `/aurora/${character.id}?tab=memories`,
            matchPriority: rankMatch('body', memory.summary, query),
            createdAt: memory.createdAt || new Date().toISOString(),
            updatedAt: memory.updatedAt || new Date().toISOString(),
            characterId: memory.characterId,
            characterName: character.name,
            importance: memory.importance || 5,
            source: memory.source || 'AUTO',
          });
          }
      }
    }

    // Search documents across every enabled document store (if requested)
    if (requestedTypes.includes('documents')) {
      const { results: documentMatches } = await searchDocumentText(query, {
        limit: DOCUMENT_SEARCH_LIMIT,
      });

      for (const doc of documentMatches) {
        // The standalone deep link is the safe default: a middle-click or a
        // no-JS open lands in chat-less Document Mode, which notifies no
        // conversation of the open or of any later edit. The search UI's click
        // handler upgrades to an in-chat open when a Salon is focused.
        const url =
          `/workspace?open=document-standalone&scope=document_store` +
          `&mountPoint=${encodeURIComponent(doc.mountPointId)}` +
          `&filePath=${encodeURIComponent(doc.relativePath)}`;

        allResults.push({
          id: doc.linkId,
          type: 'documents',
          name: doc.fileName,
          matchedField: doc.matchedField,
          matchedValue: truncateText(doc.matchedValue, 200, { ellipsis: '' }),
          snippet: doc.snippet,
          url,
          matchPriority: doc.matchPriority,
          createdAt: doc.updatedAt,
          updatedAt: doc.updatedAt,
          mountPointId: doc.mountPointId,
          mountPointName: doc.mountPointName,
          storeType: doc.storeType,
          relativePath: doc.relativePath,
        });
      }
    }

    // Search tags (if requested)
    if (requestedTypes.includes('tags')) {
      const tags = await repos.tags.findAll();
      const matchingTags = tags.filter((t) =>
        t.name.toLowerCase().includes(lowerQuery)
      );

      // How many characters and chats carry each matching tag. Characters are
      // always loaded above; chats only when a chat or message search asked
      // for them, so a tags-only search loads them here.
      const usageByTag = new Map<string, number>();
      if (matchingTags.length > 0) {
        const taggedChats = needChats
          ? chats
          : (await repos.chats.findAll()).filter(c => isListedInGlobalSearch(c.chatType));
        for (const tagged of [...characters, ...taggedChats]) {
          for (const tagId of new Set(tagged.tags ?? [])) {
            usageByTag.set(tagId, (usageByTag.get(tagId) ?? 0) + 1);
          }
        }
        logger.debug('[Search v1] Counted tag usage', {
          matchingTags: matchingTags.length,
          characters: characters.length,
          chats: taggedChats.length,
        });
      }

      for (const tag of matchingTags) {
        allResults.push({
          id: tag.id,
          type: 'tags',
          name: tag.name,
          matchedField: 'name',
          matchedValue: tag.name,
          snippet: tag.name,
          // There is no page that lists what carries a tag; the tag's own
          // settings card is the one place a tag has.
          url: '/settings?section=tags',
          matchPriority: rankMatch('name', tag.name, query),
          createdAt: tag.createdAt || new Date().toISOString(),
          updatedAt: tag.updatedAt || new Date().toISOString(),
          usageCount: usageByTag.get(tag.id) ?? 0,
          quickHide: tag.quickHide || false,
        });
      }
    }

    // One group per type that matched, in the fixed order, each sorted on
    // its own: a type's best hits are never crowded out by a more numerous one.
    const groups: SearchGroup[] = [];
    const countsByType: Partial<Record<SearchType, number>> = {};
    for (const type of ALL_SEARCH_TYPES) {
      const ofType = allResults.filter((r) => r.type === type);
      if (ofType.length === 0) continue;
      ofType.sort(compareResults);
      const results = ofType.slice(offset, offset + perType);
      countsByType[type] = ofType.length;
      groups.push({
        type,
        total: ofType.length,
        results,
        hasMore: offset + results.length < ofType.length,
      });
    }
    const totalCount = allResults.length;

    logger.info('[UI Search v1] Search completed', {
      query,
      totalCount,
      perType,
      offset,
      returnedCount: groups.reduce((n, g) => n + g.results.length, 0),
      countsByType,
    });

    const response: SearchResponse = { query, groups, totalCount, countsByType };
    return successResponse(response);
  } catch (error) {
    logger.error(
      '[UI Search v1] Error during search',
      {},
      toError(error)
    );
    return serverError('Search failed');
  }
});
