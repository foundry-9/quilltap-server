/**
 * Characters API v1 - GET Handler
 *
 * GET /api/v1/characters - List all characters
 */

import { requestUrl } from '@/lib/api/request-url';
import type { CharacterListResponse } from '@/lib/api/contract/responses/characters';
import { enrichWithDefaultImage } from '@/lib/api/middleware';
import { logger } from '@/lib/logger';
import { serverError, successResponse, type ApiResponse } from '@/lib/api/responses';
import type { RequestContext } from '@/lib/api/middleware';
import { diagramStyleOrDefault } from '@/lib/markdown/diagrams';
import { resolveCharacterKind } from '@/lib/characters/kind';
import { toError } from '@/lib/error-utils';

export async function handleGet(
  req: Request,
  ctx: RequestContext
): Promise<ApiResponse> {
  const { user, repos } = ctx;

  try {
    let characters = await repos.characters.findAll();

    const { searchParams } = requestUrl(req);

    // Archived filter — the single chokepoint for every picker and roster
    // (character-archive spec §5.1). Default excludes tombstones so no
    // consumer offers an archived character for a chat, group, mail, or
    // image dialog; the Aurora roster opts in with include/only.
    const archivedFilter = searchParams.get('archived');
    if (archivedFilter === 'only') {
      characters = characters.filter((c) => Boolean(c.archivedAt));
    } else if (archivedFilter !== 'include') {
      characters = characters.filter((c) => !c.archivedAt);
    }

    // Filter by NPC status
    const npcFilter = searchParams.get('npc');
    if (npcFilter === 'true') {
      characters = characters.filter((c) => c.npc === true);
    } else if (npcFilter === 'false') {
      characters = characters.filter((c) => !c.npc);
    }

    // Filter by controlledBy
    const controlledByFilter = searchParams.get('controlledBy');
    if (controlledByFilter === 'user') {
      characters = characters.filter((c) => c.controlledBy === 'user');
    } else if (controlledByFilter === 'llm') {
      characters = characters.filter((c) => c.controlledBy === 'llm' || c.controlledBy === undefined);
    }

    // Sort by createdAt descending
    characters.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    // A partner is only named here, and a name is a column: reading the
    // partner's vault let one unreadable vault fail the whole list.
    const partnerNames = await repos.characters.findNamesByIds(
      characters.flatMap((character) => (character.defaultPartnerId ? [character.defaultPartnerId] : [])),
    );
    logger.debug('[Characters v1] Named default partners', { partners: partnerNames.size });

    // One count for the whole list; loading each character's chats to count
    // them held the server for as long as the list was long.
    const chatCounts = await repos.chats.countByCharacterIds(characters.map((character) => character.id));

    // Enrich characters
    const enrichedCharacters = await Promise.all(
      characters.map(async (character) => {
        const defaultImage = await enrichWithDefaultImage(character.defaultImageId, repos);

        const defaultPartnerName = character.defaultPartnerId
          ? partnerNames.get(character.defaultPartnerId) ?? null
          : null;

        return {
          id: character.id,
          name: character.name,
          title: character.title,
          description: character.description,
          defaultImageId: character.defaultImageId,
          defaultImage,
          isFavorite: character.isFavorite,
          controlledBy: character.controlledBy ?? 'llm',
          canBeCarina: character.canBeCarina ?? false,
          canChooseOutfit: character.canChooseOutfit ?? false,
          canDrawDiagrams: character.canDrawDiagrams ?? false,
          diagramStyle: diagramStyleOrDefault(character.diagramStyle),
          kind: resolveCharacterKind(character),
          defaultConnectionProfileId: character.defaultConnectionProfileId || null,
          defaultPartnerId: character.defaultPartnerId || null,
          defaultPartnerName,
          defaultTimestampConfig: character.defaultTimestampConfig || null,
          defaultScenarioId: character.defaultScenarioId || null,
          defaultSystemPromptId: character.defaultSystemPromptId || null,
          defaultImageProfileId: character.defaultImageProfileId || null,
          npc: character.npc ?? false,
          archivedAt: character.archivedAt ?? null,
          createdAt: character.createdAt,
          tags: character.tags || [],
          updatedAt: character.updatedAt,
          systemPrompts: (character.systemPrompts || []).map(p => ({
            id: p.id,
            name: p.name,
            isDefault: p.isDefault,
          })),
          scenarios: (character.scenarios || []).map(s => ({
            id: s.id,
            title: s.title,
            content: s.content,
          })),
          _count: {
            chats: chatCounts.get(character.id) ?? 0,
          },
        };
      })
    );

    return successResponse<CharacterListResponse>({
      characters: enrichedCharacters,
      count: enrichedCharacters.length,
    });
  } catch (error) {
    logger.error('[Characters v1] Error listing characters', {}, toError(error));
    return serverError('Failed to fetch characters');
  }
}
