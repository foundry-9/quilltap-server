/**
 * Characters API v1 - POST Handler
 *
 * POST /api/v1/characters - Create a new character
 * POST /api/v1/characters?action=ai-wizard - AI wizard generation
 * POST /api/v1/characters?action=ai-wizard-stream - AI wizard generation (streaming)
 * POST /api/v1/characters?action=import - Import SillyTavern character
 * POST /api/v1/characters?action=quick-create - Quick create minimal character
 * POST /api/v1/characters?action=reset-builtins - Reset built-in characters
 */

import { dispatchAction } from '@/lib/api/middleware/actions';
import {
  importSTCharacter,
  normalizeSTCardData,
  parseSTCharacterFile,
  stCardTagNames,
  type ParsedSTCharacterFile,
  type STCharacterV2,
} from '@/lib/sillytavern/character';
import { runCharacterWizard, runCharacterWizardStreaming, type WizardRequest, type WizardProgressEvent } from '@/lib/services/character-wizard.service';
import { logger } from '@/lib/logger';
import { badRequest, created, serverError, type ApiResponse } from '@/lib/api/responses';
import type { CharacterCreatedResponse } from '@/lib/api/contract/responses/characters';
import { executeCascadeDelete } from '@/lib/cascade-delete';
import { getSeedImports } from '@/first-startup';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { reseedAvatarsForCharacters } from '@/lib/startup/seed-initial-data';
import { writeCharacterAvatarToVault } from '@/lib/file-storage/character-vault-bridge';
import type { RequestContext } from '@/lib/api/middleware';
import { createCharacterSchema } from '@/lib/characters/api-schemas';
import { BUILTIN_CHARACTER_NAMES, planBuiltinReset } from '@/lib/characters/builtin-reset';
import { getRepositories } from '@/lib/repositories/factory';
import { API } from '@/lib/api/contract';
import { quickCreateSchema, wizardRequestSchema } from '@/lib/api/contract/schemas/characters';
import { requireLinkIdField } from '@/lib/api/stored-file-field';
import { mapTagIds } from '@/lib/tags/ids';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { runStoppable } from '@/lib/process/stoppable-runs';
import { publicErrorMessage, withPublicErrors } from '@/lib/public-error-text';
import { stillThere } from '@/lib/database/repository-errors';
import { readOr } from '@/lib/database/repositories/read-or';

// ============================================================================
// Action List
// ============================================================================


// ============================================================================
// Helper Functions
// ============================================================================

// ============================================================================
// Named Handlers
// ============================================================================

async function handleResetBuiltins(_req: Request, context: RequestContext) {
  const { user, repos } = context;
  const actionContext = 'characters-reset-builtins';

  try {
    const allCharacters = await repos.characters.findAll();
    const existingByName = new Map(
      allCharacters
        .filter(character => BUILTIN_CHARACTER_NAMES.some(name => name.toLowerCase() === character.name.toLowerCase()))
        .map(character => [character.name.toLowerCase(), character])
    );

    const preservedIds: Record<string, string | null> = {
      Lorian: existingByName.get('lorian')?.id ?? null,
      Riya: existingByName.get('riya')?.id ?? null,
    };

    logger.info('[Characters v1] Reset built-ins started', {
      context: actionContext,
      userId: user.id,
      preservedIds,
    });

    const seedImport = getSeedImports().find(entry => entry.filename === 'lorian-and-riya.qtap');
    if (!seedImport) {
      logger.error('[Characters v1] Built-in seed import missing', { context: actionContext });
      return badRequest('Built-in character seed data is unavailable');
    }

    // Planned before anything is deleted: a read that failed after the delete
    // would end the reset with the built-ins gone and not yet imported.
    //
    // Each built-in comes back under the id it had, so the chats and links
    // that named it keep resolving. The importer keeps a bundle's ids only
    // under `preserveIds`, and then refuses on any id already taken — the plan
    // rewrites every id the bundle claims so that cannot happen.
    const plan = await planBuiltinReset(
      seedImport.data,
      preservedIds,
      async (id) => Boolean(await getRepositories().characters.findByIdRaw(id))
    );
    logger.debug('[Characters v1] Reset built-ins id plan', {
      context: actionContext,
      characterIds: plan.characterIds,
      remappedIdCount: plan.remappedIdCount,
    });

    const deletedCharacters: string[] = [];

    for (const characterName of BUILTIN_CHARACTER_NAMES) {
      const existingCharacter = existingByName.get(characterName.toLowerCase());
      if (!existingCharacter) {
        continue;
      }

      const deleteResult = await executeCascadeDelete(existingCharacter.id, {
        deleteExclusiveChats: false,
        deleteExclusiveImages: false,
        // The import puts it back under the id it had. Memories that cannot be
        // deleted do not stop it: the other built-in may have gone already.
        keepReferences: true,
      });

      // Somebody else deleted it since it was read. It is gone, which is all the
      // reset needs; stopping here would leave the other one deleted and neither back.
      if (!deleteResult.success) {
        logger.info('[Characters v1] A built-in character was already gone during reset', {
          context: actionContext,
          characterName,
          characterId: existingCharacter.id,
        });
        continue;
      }

      deletedCharacters.push(existingCharacter.id);
    }

    const importResult = await executeImport(user.id, plan.data, {
      conflictStrategy: 'skip',
      includeMemories: true,
      includeRelatedEntities: false,
      preserveIds: true,
      dates: 'now',
    });

    if (!importResult.success) {
      logger.error('[Characters v1] Built-in re-import failed during reset', {
        context: actionContext,
        deletedCharacterIds: deletedCharacters,
        warnings: importResult.warnings,
      });
      return serverError('Failed to re-import the built-in characters');
    }

    await reseedAvatarsForCharacters([...BUILTIN_CHARACTER_NAMES], actionContext);

    const refreshedCharacters = await readOr(null, () => repos.characters.findAll(), 'the reset is answered with the ids it planned');
    const idAfterReset = (name: string): string | null => (refreshedCharacters
      ? refreshedCharacters.find(character => character.name.toLowerCase() === name.toLowerCase())?.id
      : plan.characterIds[name]) ?? null;
    const postResetIds: Record<string, string | null> = { Lorian: idAfterReset('Lorian'), Riya: idAfterReset('Riya') };

    logger.info('[Characters v1] Reset built-ins completed', {
      context: actionContext,
      userId: user.id,
      deletedCharacterIds: deletedCharacters,
      preservedIds,
      postResetIds,
      importResult,
      remappedIdCount: plan.remappedIdCount,
    });

    return Response.json({
      success: true,
      deletedCharacterIds: deletedCharacters,
      preservedIds,
      postResetIds,
      remappedIdCount: plan.remappedIdCount,
      importResult,
    });
  } catch (error) {
    logger.error('[Characters v1] Error resetting built-ins', {
      context: actionContext,
      userId: user.id,
    }, toError(error));
    return serverError('Failed to reset built-in characters');
  }
}

async function handleCreate(req: Request, context: RequestContext) {
  const { user, repos } = context;

  const body = await req.json();
  // Derived from the entity schema and strict: an unknown key is a 400. Every
  // writable field is taken here, so a new character arrives whole.
  const { systemPrompts, scenarios, physicalDescription, ...fields } = createCharacterSchema.parse(body);

  // The server mints any missing id and the timestamps.
  const now = new Date().toISOString();
  const normalizedPrompts = (systemPrompts ?? []).map((p) => ({
    ...p,
    id: p.id ?? crypto.randomUUID(),
    createdAt: p.createdAt ?? now,
    updatedAt: p.updatedAt ?? now,
  }));
  // Exactly one default; the first when none is marked (the read's rule).
  if (normalizedPrompts.length > 0 && !normalizedPrompts.some((p) => p.isDefault)) {
    normalizedPrompts[0] = { ...normalizedPrompts[0], isDefault: true };
  }
  const normalizedScenarios = (scenarios ?? []).map((s) => ({
    ...s,
    id: s.id ?? crypto.randomUUID(),
    createdAt: s.createdAt ?? now,
    updatedAt: s.updatedAt ?? now,
  }));

  const character = await repos.characters.create({
    ...fields,
    controlledBy: fields.controlledBy ?? 'llm',
    npc: fields.npc ?? false,
    isFavorite: fields.isFavorite ?? false,
    tags: [],
    partnerLinks: [],
    avatarOverrides: [],
    defaultImageId: null,
    // The physical description's id is derived from the vault on read.
    physicalDescription: physicalDescription
      ? { ...physicalDescription, id: crypto.randomUUID(), createdAt: now, updatedAt: now }
      : null,
    systemPrompts: normalizedPrompts,
    scenarios: normalizedScenarios,
    defaultSystemPromptId: normalizedPrompts.find((p) => p.isDefault)?.id ?? null,
  });

  logger.info('[Characters v1] Character created', {
    characterId: character.id,
    name: character.name,
    controlledBy: character.controlledBy || 'llm',
    npc: character.npc,
    fields: Object.keys(fields),
  });

  return created<CharacterCreatedResponse>({ character });
}

async function handleQuickCreate(req: Request, context: RequestContext) {
  const { user, repos } = context;

  const body = await req.json();
  const validatedData = quickCreateSchema.parse(body);

  logger.info('[Characters v1] Quick creating character', {
    userId: user.id,
    name: validatedData.name,
  });

  const character = await repos.characters.create({
    name: validatedData.name,
    title: null,
    description: 'Character created during chat import',
    manifesto: null,
    personality: null,
    scenarios: [],
    firstMessage: null,
    exampleDialogues: null,
    defaultConnectionProfileId: validatedData.defaultConnectionProfileId || null,
    isFavorite: false,
    tags: [] as string[],
    partnerLinks: [] as { partnerId: string; isDefault: boolean }[],
    avatarOverrides: [] as { chatId: string; imageId: string }[],
    defaultImageId: null,
    physicalDescription: null,
  });

  logger.info('[Characters v1] Quick create completed', {
    characterId: character.id,
    name: character.name,
  });

  return created({ character });
}

async function handleImport(req: Request, context: RequestContext) {
  const { user, repos } = context;

  // Read outside the try: a body that cannot be read is the middleware's 400.
  const contentType = req.headers.get('content-type');
  const formData = contentType?.includes('multipart/form-data') ? await req.formData() : null;
  const body = !formData && contentType?.includes('application/json') ? await req.json() : undefined;

  try {
    let characterData: STCharacterV2 | null = null;
    // A PNG card is also the character's portrait, and a CharX archive carries
    // one; keep the bytes so we can land them in the new vault as the avatar.
    let importedAvatar: ParsedSTCharacterFile['avatar'] = null;

    if (formData) {
      const file = formData.get('file');

      if (!file || typeof file === 'string') {
        return badRequest('No file provided');
      }

      const buffer = Buffer.from(await file.arrayBuffer());

      try {
        const parsed = await parseSTCharacterFile(buffer, file.name);
        characterData = parsed.data;
        importedAvatar = parsed.avatar;
        logger.debug('[Characters v1] Parsed SillyTavern character file', {
          filename: file.name,
          format: parsed.format,
          hasAvatar: importedAvatar !== null,
        });
      } catch (parseError) {
        logger.debug('[Characters v1] Character file could not be read', { error: getErrorMessage(parseError) });
        return badRequest(publicErrorMessage(parseError));
      }
    } else if (body !== undefined) {
      const raw = body?.characterData || body;

      if (!raw) {
        return badRequest('Character data is required');
      }
      try {
        characterData = normalizeSTCardData(raw);
      } catch (parseError) {
        logger.debug('[Characters v1] Character file could not be read', { error: getErrorMessage(parseError) });
        return badRequest(publicErrorMessage(parseError));
      }
    } else {
      return badRequest('Unsupported content type');
    }

    if (!characterData.name.trim()) {
      return badRequest('The character card has no name');
    }

    const importedData = importSTCharacter(characterData);

    // Card tags are names; Quilltap's are tag rows.
    const tagIds: string[] = [];
    for (const tagName of stCardTagNames(characterData)) {
      const tag = await repos.tags.findOrCreateByName(tagName);
      tagIds.push(tag.id);
    }

    const character = await repos.characters.create({
      ...importedData,
      isFavorite: false,
      tags: mapTagIds(tagIds),
      partnerLinks: [] as { partnerId: string; isDefault: boolean }[],
      avatarOverrides: [] as { chatId: string; imageId: string }[],
      defaultImageId: null,
      physicalDescription: null,
    });

    let defaultImageId: string | null = null;
    if (importedAvatar) {
      // create() has already provisioned the vault; land the imported
      // portrait inside it. No disk fallback: if the vault write fails the
      // character is still created (avatar regen from the UI can recover),
      // but bytes never leak into the catch-all _general/ space.
      try {
        const filename = `${character.name || 'avatar'}.${importedAvatar.ext}`;
        const written = await writeCharacterAvatarToVault({
          characterId: character.id,
          kind: 'main',
          filename,
          content: importedAvatar.bytes,
          contentType: importedAvatar.contentType,
        });
        // Post-Phase-3: defaultImageId is a doc_mount_file_links id pointing
        // at the avatar in the character's vault. The legacy `files` row
        // (and its CHARACTER tag) is no longer created.
        stillThere(await repos.characters.update(character.id, { defaultImageId: written.linkId }), 'The character');
        defaultImageId = written.linkId;
      } catch (avatarError) {
        logger.error(
          '[Characters v1] Failed to persist imported SillyTavern avatar; character kept without portrait',
          {
            characterId: character.id,
            error: getErrorMessage(avatarError),
          },
        );
      }
    }

    logger.info('[Characters v1] Character imported', {
      characterId: character.id,
      name: character.name,
      hasAvatar: defaultImageId !== null,
      tagCount: tagIds.length,
    });

    return created({
      character: {
        id: character.id,
        name: character.name,
        description: character.description,
        defaultImageId,
        createdAt: character.createdAt,
        updatedAt: character.updatedAt,
        // Its id was made a moment ago, so no chat can seat it. Not counted: a
        // failed count here would report a character that was saved as failed.
        _count: {
          chats: 0,
        },
      },
    });
  } catch (error) {
    logger.error('[Characters v1] Error importing character', {}, toError(error));
    return serverError('Failed to import character');
  }
}

/**
 * The wizard's source picture or document is a stored file, named by its link
 * id (refactor 4.17 Phase 5): anything else is a 400 naming the field.
 */
async function refuseWizardSourceIds(request: WizardRequest, repos: RequestContext['repos']): Promise<ApiResponse | null> {
  for (const field of ['imageId', 'documentId'] as const) {
    const id = request[field];
    if (!id) continue;
    const check = await requireLinkIdField(id, field, repos);
    if (!check.ok) return check.response;
  }
  return null;
}

async function handleAiWizard(req: Request, context: RequestContext) {
  const { user, repos } = context;

  const body = await req.json();
  const request = wizardRequestSchema.parse(body) as WizardRequest;
  const refused = await refuseWizardSourceIds(request, repos);
  if (refused) return refused;

  logger.info('[Characters v1] AI Wizard starting', {
    userId: user.id,
    characterName: request.characterName,
    fieldsToGenerate: request.fieldsToGenerate,
    sourceType: request.sourceType,
  });

  const result = await runCharacterWizard(request, user.id, repos);

  return Response.json(result);
}

async function handleAiWizardStream(req: Request, context: RequestContext) {
  const { user, repos } = context;

  const body = await req.json();
  const request = wizardRequestSchema.parse(body) as WizardRequest;
  const refused = await refuseWizardSourceIds(request, repos);
  if (refused) return refused;

  logger.info('[Characters v1] AI Wizard starting (streaming)', {
    userId: user.id,
    characterName: request.characterName,
    fieldsToGenerate: request.fieldsToGenerate,
    sourceType: request.sourceType,
  });

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const enqueue = (event: WizardProgressEvent) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(withPublicErrors(event))}\n\n`));
        } catch {
          // Stream may be closed
        }
      };

      await runStoppable('character-wizard', () => runCharacterWizardStreaming(request, user.id, repos, enqueue), {
        close: () => controller.close(),
      });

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

// ============================================================================
// Dispatch
// ============================================================================

export async function handlePost(
  req: Request,
  ctx: RequestContext
): Promise<ApiResponse> {
  return dispatchAction(
    req,
    API['/api/v1/characters'].POST,
    {
      'ai-wizard': () => handleAiWizard(req, ctx),
      'ai-wizard-stream': () => handleAiWizardStream(req, ctx),
      import: () => handleImport(req, ctx),
      'quick-create': () => handleQuickCreate(req, ctx),
      'reset-builtins': () => handleResetBuiltins(req, ctx),
    },
    () => handleCreate(req, ctx)
  );
}
