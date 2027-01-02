/**
 * Characters API v1 - GET Handler
 *
 * GET /api/v1/characters/[id] - Get a specific character
 * GET /api/v1/characters/[id]?action=export - Export character (JSON or PNG)
 * GET /api/v1/characters/[id]?action=chats - List recent chats with this character (each with its summary excerpt)
 * GET /api/v1/characters/[id]?action=cascade-preview - Get cascade delete preview
 * GET /api/v1/characters/[id]?action=default-partner - Get default partner
 * GET /api/v1/characters/[id]?action=get-tags - Get character tags
 * GET /api/v1/characters/[id]?action=vault-health - Keystones present / parsing, from the row (works on a broken vault)
 */

import { requestUrl } from '@/lib/api/request-url';
import { exists, enrichWithDefaultImage, resolveEditorTags } from '@/lib/api/middleware';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { getCascadeDeletePreview } from '@/lib/cascade-delete';
import { exportSTCharacter, createSTCharacterPNG } from '@/lib/sillytavern/character';
import { characterCardAtlasEntries } from '@/lib/atlas/lorebook-import';
import {
  readStoredFileBytes,
  resolveStoredFile,
  resolveStoredFileImage,
} from '@/lib/files/stored-file-ref';
import { isCharacterAlbumRelativePath } from '@/lib/photos/photos-paths';
import { CHARACTER_VAULT_FILE_PATHS } from '@/lib/characters/vault/layout';
import { inspectCharacterVault } from '@/lib/characters/vault/health';
import type { Character } from '@/lib/schemas/types';
import type { CharacterResponse } from '@/lib/api/contract/responses/characters';
import { logger } from '@/lib/logger';
import { readPagination } from '@/lib/api/query-params';
import { buildContentDisposition } from '@/lib/api/content-disposition';
import { badRequest, notFound, serverError, successResponse, type ApiResponse } from '@/lib/api/responses';
import type { RequestContext } from '@/lib/api/middleware';
import { readStoreFile, DEPICTION_GUIDELINES_FILENAME } from '@/lib/image-gen/aesthetic';
import { chatActivityAt, byChatActivityDesc } from '@/lib/chat/chat-activity';
import { summaryExcerpt } from '@/lib/chat/summary-excerpt';
import {
  getConciergeProvenance,
  getConciergeReason,
  getConciergeState,
} from '@/lib/concierge/chat-override';
import { deriveScriptoriumStatus } from '@/lib/scriptorium/status';
import { resolveInventoryLocation } from '@/lib/inventory/location';
import { API } from '@/lib/api/contract';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { toError } from '@/lib/error-utils';
import { toGroupBadge } from '@/lib/groups/group-badge.types';
import { readOr } from '@/lib/database/repositories/read-or';


/** The GET actions that answer from the hydrated character. */
const HYDRATED_ACTIONS = [
  'export',
  'chats',
  'default-partner',
  'get-tags',
  'stats',
  'depiction-guidelines',
] as const;
type HydratedAction = (typeof HYDRATED_ACTIONS)[number];

export async function handleGet(
  req: Request,
  ctx: RequestContext,
  id: string
): Promise<ApiResponse> {
  const { repos } = ctx;

  const hydrated = async () => {
    const row = await repos.characters.findByIdRaw(id);
    if (!exists(row)) return null;
    const character = await repos.characters.findById(id);
    return exists(character) ? hydratedGetHandlers(req, ctx, id, character) : null;
  };
  const viaHydrated = (action: HydratedAction | null) => async (): Promise<ApiResponse> => {
    const handlers = await hydrated();
    if (!handlers) return notFound('Character');
    return action === null ? handlers.fallback() : handlers.actions[action]();
  };

  return dispatchAction(
    req,
    API['/api/v1/characters/[id]'].GET,
    {
      ...(Object.fromEntries(HYDRATED_ACTIONS.map((a) => [a, viaHydrated(a)])) as Record<HydratedAction, () => Promise<ApiResponse>>),
      'cascade-preview': () => handleCascadePreview(id),
      'vault-health': async () => {
        const row = await repos.characters.findByIdRaw(id);
        return exists(row)
          ? Response.json({ health: await inspectCharacterVault(row) })
          : notFound('Character');
      },
    },
    viaHydrated(null),
  );
}

async function handleCascadePreview(id: string): Promise<ApiResponse> {
  try {
    const preview = await getCascadeDeletePreview(id);
    if (!preview) return notFound('Character');
    logger.debug('[Characters v1] Cascade delete preview read', {
      characterId: id,
      exclusiveChats: preview.exclusiveChats.length,
      exclusiveCharacterImages: preview.exclusiveCharacterImages.length,
      exclusiveChatImages: preview.exclusiveChatImages.length,
      imagesUnchecked: preview.imagesUnchecked,
      memories: preview.memoryCount,
    });
    return Response.json({
      characterId: preview.characterId,
      characterName: preview.characterName,
      exclusiveChats: preview.exclusiveChats.map(c => ({
        id: c.chat.id,
        title: c.chat.title,
        messageCount: c.messageCount,
        lastMessageAt: c.chat.lastMessageAt,
      })),
      exclusiveCharacterImageCount: preview.exclusiveCharacterImages.length,
      exclusiveChatImageCount: preview.exclusiveChatImages.length,
      totalExclusiveImageCount:
        preview.exclusiveCharacterImages.length + preview.exclusiveChatImages.length,
      imagesUnchecked: preview.imagesUnchecked,
      memoryCount: preview.memoryCount,
    });
  } catch (error) {
    logger.error('[Characters v1] Error generating cascade delete preview', { characterId: id }, toError(error));
    return serverError('Failed to generate preview');
  }
}

function hydratedGetHandlers(
  req: Request,
  ctx: RequestContext,
  id: string,
  character: Character
): { actions: Record<HydratedAction, () => Promise<ApiResponse>>; fallback: () => Promise<ApiResponse> } {
  const { repos } = ctx;

  const handleGetDefault = async (): Promise<ApiResponse> => {
    try {
      const defaultImage = await enrichWithDefaultImage(character.defaultImageId, repos);
      const chatCounts = await repos.chats.countByCharacterIds([id]);

      const enrichedCharacter = {
        ...character,
        defaultImage,
        _count: {
          chats: chatCounts.get(id) ?? 0,
        },
      };

      return successResponse<CharacterResponse>({ character: enrichedCharacter });
    } catch (error) {
      logger.error('[Characters v1] Error fetching character', { characterId: id }, toError(error));
      return serverError('Failed to fetch character');
    }
  };

  return {
    actions: {
    export: async () => {
      try {
        // A tombstone export would be a pruned shell, and the full bundle
        // already sits on disk as its archive bundle (spec §4.1).
        if (character.archivedAt) {
          return badRequest('This character is archived; rehydrate them to export, or use their archive bundle.');
        }

        const { searchParams } = requestUrl(req);
        const format = searchParams.get('format') || 'json';

        // Cards carry tag names; Quilltap stores tag ids.
        const tagIds = Array.isArray(character.tags) ? character.tags : [];
        const tagNames = tagIds.length > 0 ? (await repos.tags.findByIds(tagIds)).map((tag) => tag.name) : [];
        // The card's lorebook is rebuilt from the character's own Atlas tier.
        const atlasEntries = await characterCardAtlasEntries(repos, id);
        logger.debug('[Characters v1] Exporting SillyTavern card', {
          characterId: id,
          format,
          tagCount: tagNames.length,
          atlasEntries: atlasEntries.length,
        });

        if (format === 'png') {
          let avatarBuffer: Buffer | undefined;
          if (character.defaultImageId) {
            const resolved = await resolveStoredFile(character.defaultImageId, repos);
            const bytes = resolved ? (await readStoredFileBytes(resolved.link))?.bytes ?? null : null;
            if (bytes) {
              avatarBuffer = bytes;
            } else {
              logger.warn('[Characters v1] Could not read avatar for PNG export, using placeholder', {
                characterId: id,
                imageId: character.defaultImageId,
              });
            }
          }

          const pngBuffer = await createSTCharacterPNG(character, avatarBuffer, { tagNames, atlasEntries });

          return new Response(new Uint8Array(pngBuffer), {
            headers: {
              'Content-Type': 'image/png',
              'Content-Disposition': buildContentDisposition(`${character.name}.png`, 'attachment'),
            },
          });
        }

        const stCharacter = exportSTCharacter(character, { tagNames, atlasEntries });
        return new Response(JSON.stringify(stCharacter, null, 2), {
          headers: {
            'Content-Type': 'application/json',
            'Content-Disposition': buildContentDisposition(`${character.name}.json`, 'attachment'),
          },
        });
      } catch (error) {
        logger.error('[Characters v1] Error exporting character', { characterId: id }, toError(error));
        return serverError('Failed to export character');
      }
    },

    chats: async () => {
      try {
        const { searchParams } = requestUrl(req);
        const search = (searchParams.get('search') || '').trim();
        const { limit, offset } = readPagination(req, { defaultLimit: 10, maxLimit: 200 });

        const allChats = await withStrictRepositoryFailures(() => repos.chats.findByCharacterId(id));
        const userChats = allChats;

        // Activity is the stored `lastMessageAt` — when a character last posted
        // — not "the newest row of any kind". See `lib/chat/chat-activity.ts`.
        // The page is cut from the rows alone; only its own chats have their
        // transcripts read (#523).
        const sortedChats = [...userChats].sort(byChatActivityDesc);

        let filteredChats = sortedChats;
        if (search) {
          // Titles match by any part, from the rows; messages match by whole
          // words, through the index, or by any part where the index cannot serve
          // the term (single letters, punctuation, a script without spaces).
          const lowered = search.toLowerCase();
          const withText = new Set(
            await repos.chats.findChatIdsMatching(
              search,
              sortedChats.map((chat) => chat.id)
            )
          );
          filteredChats = sortedChats.filter(
            (chat) => chat.title?.toLowerCase().includes(lowered) || withText.has(chat.id)
          );
          logger.debug('[Characters v1] Searched character chats', {
            characterId: id,
            chats: sortedChats.length,
            messageMatches: withText.size,
            matches: filteredChats.length,
          });
        }

        const paginatedChats = await Promise.all(
          filteredChats.slice(offset, offset + limit).map(async (chat) => ({
            chat,
            messages: await repos.chats.getMessages(chat.id),
            lastMessageAt: chatActivityAt(chat),
          }))
        );
        logger.debug('[Characters v1] Character chats page', {
          characterId: id,
          total: filteredChats.length,
          offset,
          limit,
          transcriptsRead: paginatedChats.length,
        });

        const projectIds = new Set<string>();
        for (const { chat } of paginatedChats) {
          if (chat.projectId) {
            projectIds.add(chat.projectId);
          }
        }

        const projectMap = new Map<string, { id: string; name: string }>();
        for (const projectId of projectIds) {
          const project = await readOr(null, () => repos.projects.findById(projectId), 'the chats are listed without the name of a project');
          if (project) {
            projectMap.set(projectId, { id: project.id, name: project.name });
          }
        }

        // Scriptorium status for the whole page in one grouped count.
        const chunkCounts = await repos.conversationChunks.countByChatIds(
          paginatedChats.map(({ chat }) => chat.id),
        );

        const enrichedChats = await Promise.all(
          paginatedChats.map(async ({ chat, messages, lastMessageAt }) => {
            const tagData = await Promise.all(
              (chat.tags || []).map(async (tagId) => {
                const tag = await readOr(null, () => repos.tags.findById(tagId), 'the chat is listed without one of its tags');
                return tag ? { tag: { id: tag.id, name: tag.name } } : null;
              })
            );

            const messageCount = messages.filter((msg) => msg.type === 'message' && msg.role !== 'SYSTEM' && msg.role !== 'TOOL').length;
            const memoryCount = await repos.memories.countByChatId(chat.id);

            const recentMessages = messages
              .filter((msg) => msg.type === 'message')
              .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
              .slice(0, 3)
              .map((msg) => ({
                id: msg.id,
                role: msg.role,
                content: msg.content,
                createdAt: msg.createdAt,
              }));

            const project = chat.projectId ? projectMap.get(chat.projectId) || null : null;

            let storyBackground = null;
            if (chat.storyBackgroundImageId) {
              // A link, a `files.id` through its link, or a legacy row no
              // store holds (served from the row until Phase 4 files it).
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
              createdAt: chat.createdAt,
              updatedAt: chat.updatedAt,
              lastMessageAt,
              character: {
                id: character.id,
                name: character.name,
              },
              project,
              storyBackground,
              messages: recentMessages,
              // The same line the home page's resume card shows.
              summaryExcerpt: summaryExcerpt(chat.contextSummary),
              tags: tagData.filter((tag): tag is { tag: { id: string; name: string } } => tag !== null),
              conciergeState: getConciergeState(chat),
              conciergeSetBy: getConciergeProvenance(chat),
              conciergeReason: getConciergeReason(chat),
              dangerCategories: chat.dangerCategories ?? [],
              _count: {
                messages: messageCount,
                memories: memoryCount,
              },
              scriptoriumStatus: deriveScriptoriumStatus(chunkCounts.get(chat.id)),
            };
          })
        );

        return Response.json({ chats: enrichedChats, total: filteredChats.length });
      } catch (error) {
        logger.error('[Characters v1] Error fetching character chats', { characterId: id }, toError(error));
        return serverError('Failed to fetch chats');
      }
    },

    'default-partner': async () => {
      try {
        return Response.json({
          partnerId: character.defaultPartnerId || null,
        });
      } catch (error) {
        logger.error('[Characters v1] Error fetching default partner', { characterId: id }, toError(error));
        return serverError('Failed to fetch default partner');
      }
    },

    'get-tags': async () => {
      try {
        // Shared with the connection-profile route so the two answers TagEditor
        // consumes cannot drift apart again (Bug 74).
        const validTags = await resolveEditorTags(character.tags, repos);
        return Response.json({ tags: validTags });
      } catch (error) {
        logger.error('[Characters v1] Error fetching character tags', { characterId: id }, toError(error));
        return serverError('Failed to fetch character tags');
      }
    },

    stats: async () => {
      try {
        const mountPointId = character.characterDocumentMountPointId || null;

        // Fan out the independent counts. The vault file links are fetched once
        // and reused for photos, knowledge, and core so we don't re-query the
        // mount-index three times for the same mount point.
        const [memoryCount, chatCounts, wardrobeItems, fileLinks, memberships, inventoryLocation] = await Promise.all([
          repos.memories.countByCharacterId(id),
          repos.chats.countByCharacterIds([id]),
          repos.wardrobe.findByCharacterId(id),
          mountPointId ? repos.docMountFileLinks.findByMountPointId(mountPointId) : Promise.resolve([]),
          repos.groupCharacterMembers.findByCharacterId(id),
          // Read probe only — never `ensure`, so the stats never provision a folder.
          resolveInventoryLocation('character', id, repos),
        ]);

        // The character's own Inventory shelf (live objects only), split the
        // way the header shows it: archetypes (classes, never carried), kits,
        // and plain objects; "carried" is what arrives in a chat with them —
        // `equippedByDefault` on a non-archetype, kits included, exactly as
        // `applyInventoryDefaults` selects it.
        const inventoryRecords = inventoryLocation ? await inventoryLocation.readItems(false) : [];
        let inventoryArchetypes = 0;
        let inventoryKits = 0;
        let inventoryObjects = 0;
        let inventoryCarried = 0;
        for (const record of inventoryRecords) {
          if (record.isArchetype) {
            inventoryArchetypes++;
            continue;
          }
          if (record.kind === 'kit') inventoryKits++;
          else inventoryObjects++;
          if (record.equippedByDefault) inventoryCarried++;
        }

        // Photos counts through `isCharacterAlbumRelativePath`, the same
        // predicate `listCharacterGallery` filters on, so this figure and the
        // grid on the Photo Gallery tab cannot disagree. Avatar rolls
        // (`images/history/`) are not album members and are not counted here.
        // Knowledge = files under the `Knowledge/` folder; Core = files under
        // the `Core/` packet folder (the periodically re-offered core whisper).
        // All three count link rows.
        // Subprompts / Mail / Scenarios count the files in those vault folders
        // for the character page's Vault card.
        const presentPaths = new Set<string>();
        let photos = 0;
        let knowledge = 0;
        let core = 0;
        let subprompts = 0;
        let mail = 0;
        let scenarioFiles = 0;
        for (const link of fileLinks) {
          const rel = link.relativePath.toLowerCase();
          presentPaths.add(rel);
          if (isCharacterAlbumRelativePath(link.relativePath)) {
            photos++;
          }
          if (rel.startsWith('knowledge/')) knowledge++;
          if (rel.startsWith('core/')) core++;
          if (rel.startsWith('subprompts/')) subprompts++;
          if (rel.startsWith('mail/')) mail++;
          if (rel.startsWith('scenarios/')) scenarioFiles++;
        }

        // Character Files = how many of the canonical managed vault files are
        // present (the `N/8` health figure). Counted per distinct canonical
        // path so historic case-variant duplicate rows (`Manifesto.md` +
        // `manifesto.md`) can't push the figure past the canonical set size.
        let characterFiles = 0;
        const missingCharacterFiles: string[] = [];
        for (const corePath of CHARACTER_VAULT_FILE_PATHS) {
          if (presentPaths.has(corePath.toLowerCase())) characterFiles++;
          else missingCharacterFiles.push(corePath);
        }

        // The vault's own name, for the page's link into the Scriptorium.
        const vaultMount = mountPointId ? await repos.docMountPoints.findById(mountPointId) : null;
        const vault = vaultMount ? { mountPointId: vaultMount.id, name: vaultMount.name } : null;

        // Hydrate the character's groups (membership lives in the mount-index;
        // color/icon come from each group's document store via findByIds).
        const groupIds = [...new Set(memberships.map((m) => m.groupId))];
        const groupRecords = groupIds.length > 0 ? await repos.groups.findByIds(groupIds) : [];
        // The description travels as an excerpt: the badge's tooltip is its only reader.
        const groups = groupRecords.map(toGroupBadge);

        const stats = {
          memories: memoryCount,
          conversations: chatCounts.get(id) ?? 0,
          wardrobeItems: wardrobeItems.length,
          inventory: {
            objects: inventoryObjects,
            archetypes: inventoryArchetypes,
            kits: inventoryKits,
            carriedByDefault: inventoryCarried,
          },
          photos,
          scenarios: character.scenarios?.length ?? 0,
          knowledge,
          core,
          characterFiles,
          characterFilesTotal: CHARACTER_VAULT_FILE_PATHS.length,
          missingCharacterFiles: mountPointId ? missingCharacterFiles : [],
          subprompts,
          mail,
          scenarioFiles,
        };

        logger.debug('[Characters v1] Character stats computed', {
          characterId: id,
          characterFiles,
          missing: stats.missingCharacterFiles.length,
          hasVault: Boolean(vault),
          inventory: stats.inventory,
        });

        return Response.json({ stats, groups, vault });
      } catch (error) {
        logger.error('[Characters v1] Error computing character stats', { characterId: id }, toError(error));
        return serverError('Failed to compute character stats');
      }
    },

    'depiction-guidelines': async () => {
      // The Ariel Clause file from this character's own vault root. Single-tier,
      // raw (no fallback) — the editor shows exactly what's on disk. A read that
      // fails throws, and the middleware answers an error, never empty content.
      const mountId = character.characterDocumentMountPointId;
      if (!mountId) {
        return successResponse({ content: '' });
      }
      const content = await readStoreFile(mountId, DEPICTION_GUIDELINES_FILENAME);
      return successResponse({ content });
    },
    },
    fallback: handleGetDefault,
  };
}
