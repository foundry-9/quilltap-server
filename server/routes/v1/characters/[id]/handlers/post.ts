/**
 * Characters API v1 - POST Handler
 *
 * POST /api/v1/characters/[id]?action=favorite - Toggle favorite
 * POST /api/v1/characters/[id]?action=avatar - Set avatar
 * POST /api/v1/characters/[id]?action=add-tag - Add tag
 * POST /api/v1/characters/[id]?action=remove-tag - Remove tag
 * POST /api/v1/characters/[id]?action=toggle-controlled-by - Toggle user/LLM control
 * POST /api/v1/characters/[id]?action=set-default-partner - Set default partner
 * POST /api/v1/characters/[id]?action=optimize-stream - Stream character optimization progress
 * POST /api/v1/characters/[id]?action=generate-external-prompt - Generate standalone system prompt
 * POST /api/v1/characters/[id]?action=refresh-archive - Re-render and re-embed all conversations
 * POST /api/v1/characters/[id]?action=rename - Bulk rename/replace across character data, memories, and chats
 * POST /api/v1/characters/[id]?action=archive - Pack the character into an encrypted bundle and prune the vault
 * POST /api/v1/characters/[id]?action=rehydrate - Bring an archived character back from its bundle
 *
 * The full, current list of actions is the registry entry,
 * `lib/api/contract/resources/characters.ts`.
 */

import { readdressRehydratedVault } from '@/lib/startup/settle-legacy-file-references';
import { exists, enrichWithDefaultImage } from '@/lib/api/middleware';
import { recompilePlayedChats } from '@/lib/services/system-prompt-compiler/character-fanout';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { requireLinkIdField } from '@/lib/api/stored-file-field';
import { z } from 'zod';
import { logger } from '@/lib/logger';
import { notFound, badRequest, storeWriteErrorResponse, serverError, conflict, successResponse, type ApiResponse } from '@/lib/api/responses';
import type { CharacterArchivedResponse, CharacterAvatarResponse, CharacterRehydratedResponse } from '@/lib/api/contract/responses/characters';
import { runCharacterOptimizer } from '@/lib/services/character-optimizer.service';
import { OPTIMIZER_INSTRUCTIONS_MAX_LENGTH } from '@/lib/characters/optimizer-limits';
import type { OptimizerProgressEvent } from '@/lib/services/character-optimizer.service';
import { generateExternalPrompt } from '@/lib/services/external-prompt-generator.service';
import { enqueueConversationRender } from '@/lib/background-jobs/queue-service';
import { runCharacterRename } from '@/lib/services/character-rename.service';
import { ReplaceInProgressError } from '@/lib/search-replace/run-lock';
import {
  archiveCharacter,
  rehydrateCharacter,
  CharacterRehydrationError,
  ArchiveVerificationError,
} from '@/lib/characters/archive-service';
import {
  ArchiveKeyUnavailableError,
  ArchivePassphraseMismatchError,
  ArchiveIntegrityError,
  ArchiveFormatError,
} from '@/lib/characters/archive-crypto';
import type { RequestContext } from '@/lib/api/middleware';
import type { Character } from '@/lib/schemas/types';
import { FixedPathOccupiedError } from '@/lib/mount-index/fixed-path-occupied-error';
import { repairCharacterVault } from '@/lib/characters/vault/health';
import { CharacterArchivedError } from '@/lib/characters/archive-guard';
import { publishRealtime } from '@/lib/realtime/bus';
import { API } from '@/lib/api/contract';
import {
  addTagSchema,
  avatarSchema,
  generateExternalPromptSchema,
  removeTagSchema,
  renameSchema,
  setDefaultPartnerSchema,
} from '@/lib/api/contract/schemas/characters';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { runStoppable } from '@/lib/process/stoppable-runs';
import { publicErrorMessage, withPublicErrors } from '@/lib/public-error-text';

const optimizeStreamSchema = z.object({
  connectionProfileId: z.string().uuid(),
  maxMemories: z.number().int().min(5).max(200).optional().default(30),
  searchQuery: z.string().max(500).optional().default(''),
  useSemanticSearch: z.boolean().optional().default(true),
  sinceDate: z.string().nullable().optional().default(null),
  beforeDate: z.string().nullable().optional().default(null),
  outputMode: z.enum(['apply', 'suggestions-file']).optional().default('apply'),
  useMemories: z.boolean().optional().default(true),
  instructions: z.string().max(OPTIMIZER_INSTRUCTIONS_MAX_LENGTH).optional().default(''),
}).refine((v) => v.useMemories || v.instructions.trim().length > 0, {
  message: 'A refinement needs memories to consult, instructions to follow, or both.',
  path: ['instructions'],
});


async function handleOptimizeStream(
  req: Request,
  user: RequestContext['user'],
  repos: RequestContext['repos'],
  characterId: string
): Promise<ApiResponse> {
  const body = await req.json();
  const {
    connectionProfileId, maxMemories, searchQuery, useSemanticSearch, sinceDate, beforeDate, outputMode,
    useMemories, instructions,
  } = optimizeStreamSchema.parse(body);

  logger.info('[Characters v1] Character optimizer starting (streaming)', {
    userId: user.id,
    characterId,
    connectionProfileId,
    maxMemories,
    searchQuery: searchQuery || '(none)',
    useSemanticSearch,
    sinceDate,
    beforeDate,
    outputMode,
    useMemories,
    instructionsLength: instructions.trim().length,
  });

  const encoder = new TextEncoder();
  const optimizerOptions = {
    maxMemories, searchQuery, useSemanticSearch, sinceDate, beforeDate, outputMode, useMemories, instructions,
  };

  const stream = new ReadableStream({
    async start(controller) {
      const enqueue = (event: OptimizerProgressEvent) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(withPublicErrors(event))}\n\n`));
        } catch {
          // Stream may be closed
        }
      };

      await runStoppable(
        'character-optimizer',
        () => runCharacterOptimizer(characterId, connectionProfileId, user.id, repos, enqueue, optimizerOptions),
        { close: () => controller.close() },
      );

      try {
        controller.close();
      } catch {
        // Stream may already be closed
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    },
  });
}

/**
 * The POST actions that act on the hydrated character, and whether a success
 * changes what the character's lists and page show, which is announced on the
 * `characters` topic (#874). An action added here has to say which it is.
 */
const HYDRATED_ACTIONS = {
  favorite: true,
  avatar: true,
  'add-tag': true,
  'remove-tag': true,
  'toggle-controlled-by': true,
  'toggle-carina': true,
  'set-default-partner': true,
  archive: true,
  rehydrate: true,
  // Announces for itself: a dry run answers 200 and writes nothing.
  rename: false,
  'optimize-stream': false,
  'generate-external-prompt': false,
  'refresh-archive': false,
} as const satisfies Record<string, boolean>;
type HydratedAction = keyof typeof HYDRATED_ACTIONS;

/** Tell every open window to read this character, and the lists that hold it, again. */
function announceCharacterChange(characterId: string, action: HydratedAction): void {
  logger.debug('[Characters v1] Announcing a character change', { characterId, action });
  publishRealtime('characters', characterId);
}

export async function handlePost(
  req: Request,
  ctx: RequestContext,
  id: string
): Promise<ApiResponse> {
  const { repos } = ctx;

  // Existence first, from the row: the vault repair must reach a character
  // whose vault is broken, which a hydrated read refuses with a 503.
  const row = await repos.characters.findByIdRaw(id);
  if (!exists(row)) {
    return notFound('Character');
  }

  const viaHydrated = (action: HydratedAction) => async (): Promise<ApiResponse> => {
    const character = await repos.characters.findById(id);
    if (!exists(character)) return notFound('Character');
    const response = await hydratedPostHandlers(req, ctx, id, character)[action]();
    if (HYDRATED_ACTIONS[action] && response.ok) announceCharacterChange(id, action);
    return response;
  };

  return dispatchAction(req, API['/api/v1/characters/[id]'].POST, {
    ...(Object.fromEntries((Object.keys(HYDRATED_ACTIONS) as HydratedAction[]).map((a) => [a, viaHydrated(a)])) as Record<HydratedAction, () => Promise<ApiResponse>>),
    // Seed an absent properties.json / metadata.json (or scaffold a missing
    // vault) and nothing else — never a present file (D1, D10).
    'repair-vault': async () => {
      if (row.archivedAt) {
        throw new CharacterArchivedError(id);
      }
      const result = await repairCharacterVault(row);
      publishRealtime('characters', id);
      return Response.json(result);
    },
  });
}

function hydratedPostHandlers(
  req: Request,
  ctx: RequestContext,
  id: string,
  character: Character
): Record<HydratedAction, () => Promise<ApiResponse>> {
  const { user, repos } = ctx;

  return {
    favorite: async () => {
      const updatedCharacter = await repos.characters.setFavorite(id, !character.isFavorite);
      if (!updatedCharacter) return notFound('Character');
      logger.info('[Characters v1] Favorite toggled', {
        characterId: id,
        isFavorite: updatedCharacter.isFavorite,
      });
      return Response.json({ character: updatedCharacter });
    },

    avatar: async () => {
      const body = await req.json();
      const { imageId } = avatarSchema.parse(body);

      // Validate image if provided: a stored file's link id and nothing else
      // (refactor 4.17 Phase 5); any other id is a 400 naming the field.
      let storedImageId: string | null = null;
      if (imageId) {
        const check = await requireLinkIdField(imageId, 'imageId', repos);
        if (!check.ok) return check.response;
        const mimeType = check.link.originalMimeType;
        if (mimeType && !mimeType.startsWith('image/')) {
          return badRequest(`Invalid file type. Expected an image, got ${mimeType}`);
        }
        storedImageId = check.link.id;
        logger.debug('[Characters v1] Avatar choice is a stored file', {
          characterId: id,
          linkId: storedImageId,
        });
      }

      const updatedCharacter = await repos.characters.update(id, {
        defaultImageId: storedImageId,
      });
      if (!updatedCharacter) return notFound('Character');

      // Build response with file info
      const defaultImage = await enrichWithDefaultImage(updatedCharacter.defaultImageId, repos);

      logger.info('[Characters v1] Avatar updated', {
        characterId: id,
        newImageId: storedImageId,
      });

      // `{ character }`, like every other character-returning action.
      return successResponse<CharacterAvatarResponse>({
        character: {
          ...updatedCharacter,
          defaultImage,
        },
      });
    },

    'add-tag': async () => {
      const body = await req.json();
      const validatedData = addTagSchema.parse(body);

      // Verify tag exists and belongs to user
      const tag = await repos.tags.findById(validatedData.tagId);

      if (!tag) {
        return notFound('Tag');
      }

      if (!(await repos.characters.addTag(id, validatedData.tagId))) return notFound('Character');

      logger.info('[Characters v1] Tag added', {
        characterId: id,
        tagId: validatedData.tagId,
      });

      return Response.json({ success: true, tag }, { status: 201 });
    },

    'remove-tag': async () => {
      const body = await req.json();
      const validatedData = removeTagSchema.parse(body);

      if (!(await repos.characters.removeTag(id, validatedData.tagId))) return notFound('Character');

      logger.info('[Characters v1] Tag removed', {
        characterId: id,
        tagId: validatedData.tagId,
      });

      return Response.json({ success: true });
    },

    'toggle-controlled-by': async () => {
      // Toggle the controlledBy property
      const newControlledBy = character.controlledBy === 'user' ? 'llm' : 'user';
      const updatedCharacter = await repos.characters.setControlledBy(id, newControlledBy);
      if (!updatedCharacter) return notFound('Character');

      logger.info('[Characters v1] ControlledBy toggled', { characterId: id, controlledBy: newControlledBy });

      return Response.json({ character: updatedCharacter });
    },

    'toggle-carina': async () => {
      // Flip Carina (inline @-query answerer) eligibility. canBeCarina is
      // nullable/optional, so a null/undefined current value coerces to true.
      const newCanBeCarina = !character.canBeCarina;
      const updatedCharacter = await repos.characters.setCanBeCarina(id, newCanBeCarina);
      if (!updatedCharacter) return notFound('Character');

      logger.debug('[Characters v1] Carina eligibility toggled', { characterId: id, canBeCarina: newCanBeCarina });

      return Response.json({ character: updatedCharacter });
    },

    'set-default-partner': async () => {
      const body = await req.json();
      const { partnerId } = setDefaultPartnerSchema.parse(body);

      // If partnerId is provided, verify it exists and is user-controlled
      if (partnerId) {
        const partner = await repos.characters.findById(partnerId);
        if (!partner) {
          return notFound('Partner character');
        }
        if (partner.controlledBy !== 'user') {
          return badRequest('Partner must be a user-controlled character');
        }
        if (partnerId === id) {
          return badRequest('Character cannot be its own partner');
        }
      }

      const updatedCharacter = await repos.characters.update(id, {
        defaultPartnerId: partnerId,
      });
      if (!updatedCharacter) return notFound('Character');

      logger.info('[Characters v1] Default partner updated', {
        characterId: id,
        partnerId,
      });

      return Response.json({
        partnerId,
        success: true,
      });
    },

    'optimize-stream': () => handleOptimizeStream(req, user, repos, id),

    'generate-external-prompt': async () => {
      const body = await req.json();
      const validated = generateExternalPromptSchema.parse(body);

      logger.info('[Characters v1] External prompt generation starting', {
        userId: user.id,
        characterId: id,
        connectionProfileId: validated.connectionProfileId,
        maxTokens: validated.maxTokens,
      });

      const result = await generateExternalPrompt(id, validated, user.id, repos);

      if (!result.success) {
        return serverError(result.error || 'Generation failed');
      }

      return Response.json({ prompt: result.prompt, tokensUsed: result.tokensUsed });
    },

    'refresh-archive': async () => {
      try {
        // Find all chats this character participates in. A read that failed
        // throws; it is not "no chats".
        const chats = await withStrictRepositoryFailures(() => repos.chats.findByCharacterId(id));

        if (chats.length === 0) {
          logger.debug('[Characters v1] No conversation archive to refresh', { characterId: id });
          return Response.json({ queued: 0, failed: 0, total: 0 });
        }

        let queued = 0;
        let failed = 0;
        for (const chat of chats) {
          try {
            await enqueueConversationRender({
              chatId: chat.id,
              fullReembed: true,
            }, { lane: 'backfill' }); // a rebuild of every chat's archive, not live work
            queued++;
          } catch (error) {
            // Never a render that is already waiting: that one takes the
            // request in, and it counts as queued.
            failed++;
            logger.warn('[Characters v1] Could not queue a conversation for the archive refresh', {
              characterId: id,
              chatId: chat.id,
              error: getErrorMessage(error),
            });
          }
        }

        logger.info('[Characters v1] Conversation archive refresh queued', {
          characterId: id,
          userId: user.id,
          totalChats: chats.length,
          queued,
          failed,
        });

        if (queued === 0) {
          return serverError(`None of the ${chats.length} conversations could be queued. Nothing was refreshed.`);
        }
        return Response.json({ queued, failed, total: chats.length });
      } catch (error) {
        logger.error('[Characters v1] Error refreshing conversation archive', { characterId: id }, toError(error));
        return serverError('Failed to refresh conversation archive');
      }
    },

    archive: async () => {
      try {
        const result = await archiveCharacter(user.id, id);
        await recompilePlayedChats(id, 'archived');
        logger.info('[Characters v1] Character archived', {
          characterId: id,
          archiveFileId: result.archiveFileId,
          pruneComplete: result.pruneComplete,
        });
        return successResponse<CharacterArchivedResponse>(result);
      } catch (error) {
        if (error instanceof ArchiveKeyUnavailableError) {
          return badRequest(
            'The archive cannot be sealed: your passphrase has not been entered since Quilltap started. Unlock once (or restart and unlock), then archive again.'
          );
        }
        if (error instanceof ArchiveVerificationError) {
          logger.error('[Characters v1] Archive bundle failed verification', { characterId: id }, error);
          return serverError(publicErrorMessage(error));
        }
        const refused = storeWriteErrorResponse(error);
        if (refused) return refused;
        logger.error('[Characters v1] Error archiving character', { characterId: id }, toError(error));
        return serverError(publicErrorMessage(error, 'Failed to archive character'));
      }
    },

    rehydrate: async () => {
      try {
        const result = await rehydrateCharacter(user.id, id);
        await recompilePlayedChats(id, 'rehydrated');
        // The boot step left the tombstone's vault alone: re-address its item
        // pictures now it is live (refactor 4.17 Phase 5). Never fails the
        // rehydrate; a failure is a warning.
        const readdressed = await readdressRehydratedVault(id, repos, { archiveBundleFileId: result.archiveBundleFileId });
        if (readdressed.warning) result.warnings.push(readdressed.warning);
        logger.info('[Characters v1] Character rehydrated', {
          itemPicturesReaddressed: readdressed.itemsUpdated,
          characterId: id,
          archiveBundleFileId: result.archiveBundleFileId,
          restored: result.restored,
          warningCount: result.warnings.length,
        });
        return successResponse<CharacterRehydratedResponse>(result);
      } catch (error) {
        // Operator-fixable conditions are 400s with the named diagnosis: the
        // passphrase this bundle was sealed under (predates a change), or a
        // process that hasn't seen the passphrase yet.
        if (error instanceof ArchivePassphraseMismatchError || error instanceof ArchiveKeyUnavailableError) {
          return badRequest(error.message);
        }
        if (error instanceof CharacterRehydrationError) {
          logger.warn('[Characters v1] Character cannot be rehydrated', { characterId: id, error: error.message });
          return badRequest(publicErrorMessage(error));
        }
        if (error instanceof ArchiveVerificationError || error instanceof ArchiveIntegrityError || error instanceof ArchiveFormatError) {
          logger.error('[Characters v1] Archive bundle failed rehydration verification', { characterId: id }, error);
          return serverError(publicErrorMessage(error));
        }
        const refused = storeWriteErrorResponse(error);
        if (refused) return refused;
        logger.error('[Characters v1] Error rehydrating character', { characterId: id }, toError(error));
        return serverError(publicErrorMessage(error, 'Failed to rehydrate character'));
      }
    },

    rename: async () => {
      const body = await req.json();
      const { primaryRename, additionalReplacements, dryRun } = renameSchema.parse(body);

      if (!primaryRename && additionalReplacements.length === 0) {
        return badRequest('At least one replacement must be specified');
      }

      try {
        const result = await runCharacterRename(
          character,
          { primaryRename, additionalReplacements, dryRun },
          user.id,
          repos
        );
        if (!dryRun && result.summary.total > 0) announceCharacterChange(id, 'rename');
        return Response.json(result);
      } catch (error) {
        if (error instanceof ReplaceInProgressError) {
          logger.info('[Characters v1] Refused a rename: the Library\'s Search & Replace is running', { characterId: id });
          return conflict(error.message);
        }
        logger.error('[Characters v1] Error processing rename', { characterId: id }, toError(error));
        // The character's fields are written first, so a run that failed later may have renamed it.
        if (!dryRun) announceCharacterChange(id, 'rename');
        // An upload holds one of her vault files' paths, or she is archived: the middleware answers the 409.
        if (error instanceof FixedPathOccupiedError || error instanceof CharacterArchivedError) throw error;
        return storeWriteErrorResponse(error) ?? serverError('Failed to process rename request');
      }
    },
  };
}
