/**
 * The three profile kinds as the route factory serves them (refactor 4.17
 * profile kernel, §5.1): `connectionProfileKind`, `imageProfileKind` and
 * `embeddingProfileKind`. Everything a kind's routes do that the others do not
 * is here, as data or a hook, and nowhere in the factory
 * (`./profile-route-factory.ts`):
 *
 *  - **connection**: no provider check (a profile for a removed plugin stays
 *    editable); the fallback target rule; Courier rows need no key and no
 *    base URL, and are forced off keys, tools and images; the sort index,
 *    usage counters, prefill and vision defaults on create; a `null` counter
 *    on update means "not sent"; the list in sort order; the answers under
 *    `profile`; the tag, reorder, sort-reset, probe and auto-configure
 *    actions.
 *  - **image**: an installed plugin must provide the provider; the list
 *    default first then newest, `sortByCharacter`; the catalogue, model,
 *    options-schema, key and LoRA actions; generation.
 *  - **embedding**: an installed plugin must provide the provider; the list's
 *    vocabulary and status stats; re-embedding after a write that changes the
 *    default's output (`afterWrite`), and the refit, reindex and re-apply
 *    actions.
 *
 * Each kind's checks run in the order its route always ran them, so a
 * request with two faults gets the answer it always got.
 *
 * Server-only.
 *
 * @module lib/profiles/routes/descriptors
 */

import { requestUrl } from '@/lib/api/request-url';
import { z } from 'zod';
import { resolveEditorTags, type RequestContext } from '@/lib/api/middleware';
import { readJsonBody } from '@/lib/api/request-body';
import { API } from '@/lib/api/contract';
import { autoConfigureSchema, testConnectionSchema, testMessageSchema, addTagSchema, removeTagSchema } from '@/lib/api/contract/schemas/connection-profiles';
import { reindexBodySchema } from '@/lib/api/contract/schemas/embedding-profiles';
import { badRequest, created, errorResponse, notFound, serverError, successResponse } from '@/lib/api/responses';
import { readOr } from '@/lib/database/repositories/read-or';
import { logger } from '@/lib/logger';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';
import type { ConnectionProfile, EmbeddingProfile, ImageProfile } from '@/lib/schemas/profile.types';
import { DEFAULT_MAX_IMAGES_PER_REQUEST, DEFAULT_TOOL_RESULT_VERBATIM_TURNS } from '@/lib/schemas/profile.types';
import {
  ConnectionProfileCreateSchema,
  ConnectionProfileUpdateSchema,
  applyCourierForcing,
  checkConnectionFallback,
  withoutNullCounters,
  type ConnectionProfileCreateInput,
  type ConnectionProfileUpdateInput,
} from '@/lib/llm/connection-profile-input';
import { zeroProfileUsageCounters } from '@/lib/llm/profile-usage';
import { DEFAULT_MULTI_CHARACTER_PREFILL } from '@/lib/llm/multi-character-prefill';
import { createImageProvider } from '@/lib/llm/plugin-factory';
import { autoConfigureProfile, profileUpdateFromAutoConfigure } from '@/lib/services/auto-configure.service';
import { describeContextWindow, learnContextWindow } from '@/lib/llm/model-context-data';
import { settleModelClassSource } from '@/lib/llm/model-classes';
import { ensureOllamaWindow } from '@/lib/llm/ollama-window';
import type { ConnectionProfileContextWindowResponse } from '@/lib/api/contract/responses/profiles';
import { ImageProfileCreateSchema, ImageProfileUpdateSchema, type ImageProfileCreateInput, type ImageProfileUpdateInput } from '@/lib/image-gen/image-profile-input';
import { resolveLoraSupport } from '@/lib/image-gen/lora-support';
import { lookupHuggingFaceLora } from '@/lib/image-gen/huggingface-lookup';
import { imageQualitySchema } from '@/lib/image-gen/quality';
import { executeImageGenerationTool } from '@/lib/tools/handlers/image-generation-handler';
import { createOperationProgressEmitter, type CoreProgressEvent } from '@/lib/progress/operation-progress';
import { runStoppable } from '@/lib/process/stoppable-runs';
import { operationProgressSseResponse } from '@/lib/progress/operation-progress-sse';
import { IMAGE_GENERATION_STAGE_LABELS, type ImageGenerationStageEvent } from '@/lib/image-gen/generation-record';
import { userSeatOf } from '@/lib/schemas/chat.types';
import {
  EmbeddingProfileCreateSchema,
  EmbeddingProfileTestSchema,
  EmbeddingProfileUpdateSchema,
  type EmbeddingProfileCreateInput,
  type EmbeddingProfileUpdateInput,
} from '@/lib/embedding/embedding-profile-input';
import { isDefaultEmbeddingProfile, NOT_DEFAULT_PROFILE_MESSAGE } from '@/lib/embedding/default-profile';
import { invalidateAllEmbeddings } from '@/lib/embedding/embedding-service';
import { enqueueEmbeddingRefit, enqueueEmbeddingReindexAll, enqueueEmbeddingReapplyProfile } from '@/lib/background-jobs/queue-service';
import { releaseEmbeddingJobsAwaitingKey } from '@/lib/background-jobs/embedding-key-hold';
import { embeddingProviderRefusal, getEmbeddingProviders } from '@/lib/plugins/provider-validation';
import { listProviderFacts, listProviderNames, providerAttachmentMimeTypes } from '@/lib/plugins/provider-catalogue';
import { listProviderModels, probeProvider } from '@/lib/plugins/provider-door';
import { providerRegistry } from '@/lib/plugins/provider-registry';
import { pickProfile } from '@/lib/profiles/pick';
import { connectionProfileBase, embeddingProfileBase, imageProfileBase, isCourierProfile } from '@/lib/profiles/kind-descriptors';
import { compareTitles } from '@/lib/utils/title-sort';
import { compareProfilesInSettingsOrder } from '@/lib/profiles/settings-order';
import type { ProviderOptionsSchema } from '@quilltap/plugin-sdk';
import type { EmbeddingProfileListRow, ImageProfileListRow } from '@/lib/api/contract/responses/profiles';
import {
  enrichProfileRow,
  type EnrichedProfileRow,
  type ProfileActionTable,
  type ProfileCollectionAction,
  type ProfileIdItemAction,
  type ProfileKindDescriptor,
  type ProfileLoadedItemAction,
} from './profile-route-factory';

type Api = typeof API;

/** The list order image and embedding profiles share: the default first, then the newest. */
function defaultFirstThenNewest(a: { isDefault: boolean; createdAt: string }, b: { isDefault: boolean; createdAt: string }): number {
  if (a.isDefault !== b.isDefault) {
    return b.isDefault ? 1 : -1;
  }
  return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
}

// ============================================================================
// Connection profiles
// ============================================================================

const CONNECTION_LOG = '[Connection Profiles v1]';

/**
 * Test connection settings — kept for scripts and agents; an adapter over the
 * provider door's chat probe (`probeProvider`), with this action's own bodies.
 */
async function handleTestConnection(req: Request, { repos }: RequestContext) {
  const { provider, apiKeyId, apiKey, baseUrl } = testConnectionSchema.parse(await req.json());
  const result = await probeProvider(repos, { capability: 'chat', provider, apiKeyId, apiKey, baseUrl });

  if (!result.ok) {
    if (result.reason === 'key-not-found') return notFound('API key');
    logger.warn(`${CONNECTION_LOG} Connection test refused`, { provider, reason: result.reason });
    return successResponse({ valid: false, provider, error: result.message }, 400);
  }
  if (result.passed) {
    return successResponse({ valid: true, provider, message: result.message });
  }
  return successResponse({ valid: false, provider, error: result.error }, 400);
}

/**
 * Send a test message to verify provider functionality — kept for scripts
 * and agents; an adapter over the provider door's chat probe with a model.
 */
async function handleTestMessage(req: Request, { repos }: RequestContext) {
  const { provider, apiKeyId, baseUrl, modelName, parameters } = testMessageSchema.parse(await req.json());
  const result = await probeProvider(repos, { capability: 'chat', provider, apiKeyId, baseUrl, modelName, parameters });

  if (!result.ok) {
    if (result.reason === 'key-not-found') return notFound('API key');
    return badRequest(result.message);
  }
  if (result.passed) {
    return successResponse({
      success: true,
      provider,
      modelName,
      message: result.message,
      responsePreview: result.responsePreview,
    });
  }
  return successResponse({ success: false, provider, error: result.error }, 500);
}

/** Write each profile's place. Counts the ones that were still there. */
async function writeSortOrder(
  repos: RequestContext['repos'],
  order: ReadonlyArray<{ id: string; sortIndex: number }>,
): Promise<number> {
  let written = 0;
  for (const { id, sortIndex } of order) {
    if ((await repos.connections.update(id, { sortIndex })) !== null) written++;
  }
  return written;
}

/** Reorder profiles: set several sort indices at once. */
async function handleReorder(req: Request, { repos }: RequestContext) {
  try {
    const body = await req.json();
    const { order } = body;

    if (!Array.isArray(order)) {
      return badRequest('order must be an array of { id, sortIndex } objects');
    }

    for (const entry of order) {
      if (!entry.id || typeof entry.sortIndex !== 'number') {
        return badRequest('Each entry must have id (string) and sortIndex (number)');
      }
    }

    // Every id must be a profile that exists.
    const userProfiles = await repos.connections.findAll();
    const userProfileIds = new Set(userProfiles.map((p) => p.id));

    for (const entry of order) {
      if (!userProfileIds.has(entry.id)) {
        return notFound('Connection profile');
      }
    }

    const updated = await writeSortOrder(repos, order);

    logger.info(`${CONNECTION_LOG} Profile sort order updated`, { profileCount: updated });

    return successResponse({ success: true, updated });
  } catch (error) {
    logger.error(`${CONNECTION_LOG} Error reordering profiles`, {}, toError(error));
    return serverError('Failed to reorder profiles');
  }
}

/** Reset the sort order: the default first, then non-cheap alphabetically, then cheap alphabetically. */
async function handleResetSort(_req: Request, { repos }: RequestContext) {
  try {
    const profiles = await repos.connections.findAll();

    let sortIndex = 0;
    const updates: Array<{ id: string; sortIndex: number }> = [];

    const defaultProfile = pickProfile(profiles, { lastResort: 'none' });
    if (defaultProfile) {
      updates.push({ id: defaultProfile.id, sortIndex: sortIndex++ });
    }

    const regularProfiles = profiles
      .filter((p) => !p.isDefault && !p.isCheap)
      .sort((a, b) => compareTitles(a.name, b.name));
    for (const profile of regularProfiles) {
      updates.push({ id: profile.id, sortIndex: sortIndex++ });
    }

    const cheapProfiles = profiles
      .filter((p) => !p.isDefault && p.isCheap)
      .sort((a, b) => compareTitles(a.name, b.name));
    for (const profile of cheapProfiles) {
      updates.push({ id: profile.id, sortIndex: sortIndex++ });
    }

    const updated = await writeSortOrder(repos, updates);

    logger.info(`${CONNECTION_LOG} Profile sort order reset to default`, { profileCount: updated });

    return successResponse({ success: true, updated });
  } catch (error) {
    logger.error(`${CONNECTION_LOG} Error resetting sort order`, {}, toError(error));
    return serverError('Failed to reset sort order');
  }
}

/** Auto-configure suggestions for an unsaved profile, from its provider and model. */
async function handleAutoConfigureSuggestions(req: Request, { user }: RequestContext) {
  // Outside the try: a ZodError becomes a 400 in the request wrapper.
  const target = autoConfigureSchema.parse(await req.json());

  try {
    const result = await autoConfigureProfile(target, user.id);

    logger.info(`${CONNECTION_LOG} Auto-configure suggestions generated`, {
      provider: target.provider,
      modelName: target.modelName,
      sources: Object.fromEntries(Object.entries(result.fieldSources).map(([k, v]) => [k, v.kind])),
    });

    return successResponse({ suggestions: result });
  } catch (error) {
    logger.error(`${CONNECTION_LOG} Error auto-configuring profile`, {}, toError(error));
    return serverError(publicErrorMessage(error, 'Failed to auto-configure profile'));
  }
}

/** Tag a stored profile. */
async function handleAddTag(req: Request, { repos }: RequestContext, profile: ConnectionProfile) {
  const validatedData = addTagSchema.parse(await req.json());

  const tag = await repos.tags.findById(validatedData.tagId);
  if (!tag) {
    return notFound('Tag');
  }

  if (!(await repos.connections.addTag(profile.id, validatedData.tagId))) return notFound('Connection profile');
  logger.info(`${CONNECTION_LOG} Tag added to profile`, { profileId: profile.id, tagId: validatedData.tagId });

  return created({ success: true, tag });
}

/** Remove a tag from a stored profile. */
async function handleRemoveTag(req: Request, { repos }: RequestContext, profile: ConnectionProfile) {
  const validatedData = removeTagSchema.parse(await req.json());

  if (!(await repos.connections.removeTag(profile.id, validatedData.tagId))) return notFound('Connection profile');
  logger.info(`${CONNECTION_LOG} Tag removed from profile`, { profileId: profile.id, tagId: validatedData.tagId });

  return successResponse({ success: true });
}

/** Fill in a stored profile's settings from catalogs, web search and the default LLM, and save them. */
async function handleAutoConfigureProfile(_req: Request, { user, repos }: RequestContext, profile: ConnectionProfile) {
  try {
    const result = await autoConfigureProfile(
      {
        provider: profile.provider,
        modelName: profile.modelName,
        baseUrl: profile.baseUrl,
        apiKeyId: profile.apiKeyId,
      },
      user.id
    );

    const { update: updateData, kept: keptSettings } = profileUpdateFromAutoConfigure(profile, result);
    const updatedProfile = await repos.connections.update(profile.id, updateData);
    if (!updatedProfile) {
      return serverError('Failed to update connection profile with auto-configure results');
    }

    const enrichedProfile = await enrichProfileRow(updatedProfile, repos);

    logger.info(`${CONNECTION_LOG} Profile auto-configured`, {
      profileId: profile.id,
      provider: profile.provider,
      modelName: profile.modelName,
      result: {
        maxContext: result.maxContext,
        maxTokens: result.maxTokens,
        temperature: result.temperature,
        topP: result.topP,
        modelClass: result.modelClass,
        capability: result.capability,
        isDangerousCompatible: result.isDangerousCompatible,
        supportsTools: result.supportsTools,
        supportsImages: result.supportsImages,
        pseudoToolMode: updateData.pseudoToolMode ?? null,
      },
      keptSettings,
    });

    return successResponse({ profile: enrichedProfile, autoConfigureResult: result, keptSettings });
  } catch (error) {
    logger.error(`${CONNECTION_LOG} Error auto-configuring profile`, { profileId: profile.id }, toError(error));
    return serverError(publicErrorMessage(error, 'Failed to auto-configure connection profile'));
  }
}

type ConnectionCollection = Api['/api/v1/connection-profiles'];
type ConnectionItem = Api['/api/v1/connection-profiles/[id]'];

/**
 * The window in force for a profile, for the form (#778). An Ollama profile
 * that states none is looked up on its server first, without loading the
 * model: a Modelfile figure or an already loaded model is enough to say. A
 * llama.cpp server is asked for its catalog (#993), which loads nothing.
 */
const handleContextWindow: ProfileLoadedItemAction<ConnectionProfile> = async (_req, _ctx, profile) => {
  const statesWindow = (profile.maxContext != null && profile.maxContext > 0)
    || typeof (profile.parameters as Record<string, unknown> | null | undefined)?.num_ctx === 'number'
  if (profile.provider !== 'OLLAMA') {
    await learnContextWindow(profile.provider, profile.modelName, profile)
  } else if (!statesWindow) {
    await ensureOllamaWindow(profile.baseUrl, profile.modelName, { load: false })
  }
  const inForce = describeContextWindow(profile.provider, profile.modelName, profile)
  logger.debug(`${CONNECTION_LOG} Context window in force`, {
    profileId: profile.id,
    contextWindow: inForce.contextWindow,
    source: inForce.source,
  })
  return successResponse<ConnectionProfileContextWindowResponse>(inForce)
}

export const connectionProfileKind: ProfileKindDescriptor<ConnectionProfile, ConnectionProfileCreateInput, ConnectionProfileUpdateInput> = {
  kind: 'connection',
  contract: { collection: API['/api/v1/connection-profiles'], item: API['/api/v1/connection-profiles/[id]'] },
  logPrefix: CONNECTION_LOG,
  repo: connectionProfileBase.repo,
  createSchema: ConnectionProfileCreateSchema,
  updateSchema: ConnectionProfileUpdateSchema,
  // `null` for the image cap or the verbatim window means "not sent": both columns always hold a number.
  normalizeUpdate: (patch) => withoutNullCounters(patch) as ConnectionProfileUpdateInput,
  checks: {
    create: ['references', 'apiKey', 'baseUrl', 'name'],
    update: ['references', 'apiKey', 'name'],
  },
  checkReferences: (input, ctx, existing) => checkConnectionFallback(input, ctx, existing?.id),
  keyless: connectionProfileBase.keyless,

  async prepareCreate(input, { repos }) {
    const isCourier = isCourierProfile(input);

    // Clients that don't send the field (the setup wizard among them) get the
    // default: off. The `[Name]` prefill is opt-in per profile.
    const multiCharacterPrefill =
      typeof input.multiCharacterPrefill === 'boolean' ? input.multiCharacterPrefill : DEFAULT_MULTI_CHARACTER_PREFILL;
    logger.debug('Resolved multi-character prefill for new connection profile', {
      provider: input.provider,
      modelName: input.modelName,
      multiCharacterPrefill,
      sent: typeof input.multiCharacterPrefill === 'boolean',
    });

    // Default supportsImageUpload from the provider plugin's attachment
    // declaration (the provider catalogue), so clients that don't send the
    // field get a vision-capable default on providers whose plugin sends images.
    const supportsImageUpload =
      typeof input.supportsImageUpload === 'boolean'
        ? input.supportsImageUpload
        : providerAttachmentMimeTypes(input.provider).includes('image/jpeg');

    // Auto-assign sortIndex to max existing + 1; a sent one is not honoured.
    const existingProfiles = await repos.connections.findAll();
    const maxSortIndex = existingProfiles.reduce((max, p) => Math.max(max, p.sortIndex ?? 0), -1);
    const { sortIndex: _ignoredSortIndex, ...fields } = withoutNullCounters(input);

    // Courier profiles force tool/web-search/vision flags off regardless of
    // what the client sent — the external LLM can't reach them.
    return {
      ...applyCourierForcing(
        {
          ...fields,
          apiKeyId: fields.apiKeyId ?? null,
          baseUrl: fields.baseUrl ?? null,
          fallbackProfileId: fields.fallbackProfileId ?? null,
          modelClass: fields.modelClass ?? null,
          modelClassSource: settleModelClassSource(fields, null) ?? null,
          capability: fields.capability ?? null,
          maxContext: fields.maxContext ?? null,
          multiCharacterPrefill,
          supportsImageUpload,
          maxImagesPerRequest: fields.maxImagesPerRequest ?? DEFAULT_MAX_IMAGES_PER_REQUEST,
          toolResultVerbatimTurns: fields.toolResultVerbatimTurns ?? DEFAULT_TOOL_RESULT_VERBATIM_TURNS,
        },
        isCourier
      ),
      tags: [],
      sortIndex: maxSortIndex + 1,
      ...zeroProfileUsageCounters(),
    } as Omit<ConnectionProfile, 'id' | 'createdAt' | 'updatedAt'>;
  },

  // Courier-mode gates (no key, no tools, …) hinge on the transport after
  // this write: the newly-set value, else the stored one.
  prepareUpdate: (patch, existing) => {
    const forced = applyCourierForcing(patch, isCourierProfile({ transport: patch.transport ?? existing.transport })) as Partial<ConnectionProfile>;
    // Where the class came from is settled here, after Courier forcing may
    // have cleared it, so no client decides it alone.
    const modelClassSource = settleModelClassSource(forced, existing);
    if (modelClassSource === undefined) {
      const { modelClassSource: _unsettled, ...rest } = forced;
      return rest;
    }
    return { ...forced, modelClassSource };
  },

  // By sort index, then by name for ties: the one Settings order.
  listOrder: compareProfilesInSettingsOrder,

  shapes: { single: 'wrapped', deleted: { success: true } },
  failures: {
    list: 'Failed to fetch connection profiles',
    get: 'Failed to fetch connection profile',
    delete: 'Failed to delete connection profile',
    updateReturnedNothing: 'Failed to update connection profile',
  },
  actions: {
    collection: {
      POST: {
        'test-connection': handleTestConnection,
        'test-message': handleTestMessage,
        reorder: handleReorder,
        'reset-sort': handleResetSort,
        'auto-configure': handleAutoConfigureSuggestions,
      } satisfies ProfileActionTable<ConnectionCollection['POST'], ProfileCollectionAction>,
    },
    item: {
      GET: {
        'get-tags': async (_req, { repos }, profile) =>
          successResponse({ tags: await resolveEditorTags(profile.tags, repos) }),
        'context-window': handleContextWindow,
      } satisfies ProfileActionTable<ConnectionItem['GET'], ProfileLoadedItemAction<ConnectionProfile>>,
      POST: {
        loadFirst: true,
        handlers: {
          'add-tag': handleAddTag,
          'remove-tag': handleRemoveTag,
          'auto-configure': handleAutoConfigureProfile,
        } satisfies ProfileActionTable<ConnectionItem['POST'], ProfileLoadedItemAction<ConnectionProfile>>,
      },
    },
  },
};

// ============================================================================
// Image profiles
// ============================================================================

const IMAGE_LOG = '[Image Profiles v1]';

const generateImageSchema = z.object({
  prompt: z.string().min(1).max(4000),
  chatId: z.uuid().optional(),
  /**
   * This call's options over the profile's stored ones (#592): the keys the
   * provider's options schema declares. `null` clears a stored value for
   * this call. Never written back to the profile.
   */
  parameters: z.record(z.string(), z.unknown().nullable()).optional(),
  /**
   * Whether the pictures are filed for `chatId` as they are made. The
   * Generate Image dialog sends false (#593) and files the ones the user
   * keeps (`keep-generated-images`). Default true.
   */
  fileForChat: z.boolean().optional(),
  /** "Use the scene" (#594): the prompt is the brief for a picture built from the chat's scene. Needs `chatId`. */
  useScene: z.boolean().optional(),
  /** Correlates the stage events on `?action=generate-progress` (#595). */
  progressId: z.uuid().optional(),
  count: z.int().min(1).max(10).prefault(1),
  size: z.string().optional(),
  quality: imageQualitySchema.optional(),
  style: z.enum(['vivid', 'natural']).optional(),
  aspectRatio: z.string().optional(),
  negativePrompt: z.string().optional(),
});

/**
 * Handle list-providers (kept for scripts and agents; the editor reads
 * `GET /api/v1/providers`). An adapter over the provider catalogue with the
 * shape this action has always answered.
 */
async function handleListImageProviders() {
  try {
    const imageProviders = listProviderFacts({ capability: 'image' }).map((facts) => ({
      value: facts.name,
      label: facts.displayName || facts.name,
      defaultModels: facts.imageModels.map((model) => model.id),
      // API keys are registered under provider names
      apiKeyProvider: facts.name,
      legacyNames: facts.legacyNames,
    }));
    logger.debug(`${IMAGE_LOG} Listed image providers`, { count: imageProviders.length });
    return successResponse({
      providers: imageProviders,
      count: imageProviders.length,
    });
  } catch (error) {
    logger.error(`${IMAGE_LOG} Error in list-providers`, {}, toError(error));
    return serverError('Failed to fetch providers');
  }
}

/**
 * Handle list-models — kept for scripts and agents; an adapter over the
 * provider door's image list (`listProviderModels`), with this action's own
 * body.
 */
async function handleListImageModels(req: Request, { repos }: RequestContext) {
  try {
    const { searchParams } = requestUrl(req);
    const provider = searchParams.get('provider');
    const apiKeyId = searchParams.get('apiKeyId');

    if (!provider) {
      return badRequest('Provider is required');
    }

    const result = await listProviderModels(repos, { capability: 'image', provider, apiKeyId });
    if (!result.ok) {
      return errorResponse(result.message, result.status);
    }
    const { list } = result;
    logger.debug(`${IMAGE_LOG} Listed image models`, { provider, count: list.count, source: list.source });

    return successResponse({
      provider: list.provider,
      models: list.models,
      supportedModels: list.supportedModels,
      source: list.source,
      loraSupport: list.loraSupport,
      ...(list.fetchError ? { fetchError: list.fetchError } : {}),
    });
  } catch (error) {
    logger.error(`${IMAGE_LOG} Error in list-models`, {}, toError(error));
    return serverError('Failed to fetch models');
  }
}

/**
 * Handle options-schema: ask the provider's plugin for the fields the
 * image-profile editor should render, for the selected model. A gateway
 * routing to hundreds of image models legitimately answers with different
 * legal sizes and a different `n` ceiling per model, so the editor refetches
 * whenever the model changes. A provider without the hook answers `null` and
 * the editor shows no options (as the quick Generate Image dialog offers no
 * per-picture choice beyond count and size); a plugin that throws costs a
 * warning line, not a broken form.
 */
async function handleOptionsSchema(req: Request) {
  const { searchParams } = requestUrl(req);
  const provider = searchParams.get('provider');
  const model = searchParams.get('model') ?? undefined;

  if (!provider) {
    return badRequest('Provider is required');
  }

  const plugin = providerRegistry.getProvider(provider);
  if (!plugin) {
    return badRequest(`Provider ${provider} is not available`);
  }

  let optionsSchema: ProviderOptionsSchema | null = null;
  try {
    optionsSchema = plugin.image?.getOptionsSchema?.({ modelName: model }) ?? null;
  } catch (err) {
    logger.warn(`${IMAGE_LOG} getImageProviderOptionsSchema threw`, { provider, model, error: getErrorMessage(err) });
    optionsSchema = null;
  }

  const support = resolveLoraSupport(provider, model);

  logger.debug(`${IMAGE_LOG} Served image options schema`, {
    provider,
    model,
    hasSchema: optionsSchema !== null,
    groupCount: optionsSchema?.groups.length ?? 0,
    loraSupport: support ? { maxLoras: support.maxLoras } : null,
  });

  return successResponse({
    provider,
    model: model ?? null,
    optionsSchema,
    loraSupport: support,
  });
}

/**
 * Handle validate-key — kept for scripts and agents; an adapter over the
 * provider door's image probe (a model list with the key), with this
 * action's own bodies.
 */
async function handleValidateKey(req: Request, { repos }: RequestContext) {
  try {
    const body = await req.json();
    const { provider, apiKeyId } = body;

    if (!provider) {
      return badRequest('Provider is required');
    }

    if (!apiKeyId) {
      return badRequest('API key ID is required');
    }

    const result = await probeProvider(repos, { capability: 'image', provider, apiKeyId });
    if (!result.ok) {
      // A key id that names no stored key is a missing record, not a key the
      // provider rejected (#557): 404, as elsewhere in the API.
      if (result.reason === 'key-not-found') {
        logger.debug(`${IMAGE_LOG} validate-key: no stored key with that id`, { provider, apiKeyId });
        return notFound('API key');
      }
      // A key saved for another provider is refused with its own status; the
      // other refusals answer as this action always has.
      const status = result.reason === 'key-for-another-provider' ? result.status : 200;
      logger.debug(`${IMAGE_LOG} validate-key: probe refused`, { provider, reason: result.reason, status });
      return successResponse({ valid: false, message: result.message }, status);
    }
    if (result.passed) {
      return successResponse({ valid: true, message: result.message, modelCount: result.modelCount });
    }
    return successResponse({ valid: false, message: result.error });
  } catch (error) {
    logger.error(`${IMAGE_LOG} Error in validate-key`, {}, toError(error));
    return serverError('Failed to validate API key');
  }
}

/**
 * Handle lora-metadata: ask HuggingFace what it knows about a LoRA source and
 * hand the answer back verbatim. It renders no compatibility verdict (see
 * `lib/image-gen/huggingface-lookup`), so this is a read-out the user
 * interprets, not a gate. POST because the optional `hfToken` is a
 * credential, which does not belong in a query string.
 */
async function handleLoraMetadata(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return badRequest('A JSON body with a `source` is required');
  }

  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return badRequest('A JSON body with a `source` is required');
  }

  const { source, hfToken } = body as { source?: unknown; hfToken?: unknown };

  if (typeof source !== 'string' || source.trim().length === 0) {
    return badRequest('A LoRA source is required');
  }
  if (hfToken !== undefined && typeof hfToken !== 'string') {
    return badRequest('hfToken must be a string when supplied');
  }

  const result = await lookupHuggingFaceLora(
    source,
    typeof hfToken === 'string' && hfToken.length > 0 ? hfToken : undefined
  );

  // Failures answer 200 with `ok: false`: "HuggingFace would not tell us" is
  // a result the editor displays, not an error the form should treat as a
  // broken request.
  return successResponse(result);
}

/**
 * The seat the user asks from, for `{{me}}` / `{{I}}` / `{{char}}` (#591): the
 * seat the user owns, the one the Generate Image dialog labels `{{me}}` (the
 * first, if there are several); with none, a seat the user is impersonating.
 * `undefined` when the chat is gone or the user drives no seat in it, and the
 * expansion falls back as for any caller-less request.
 */
async function userSeatOfChat(repos: RequestContext['repos'], chatId: string): Promise<string | undefined> {
  const chat = await repos.chats.findById(chatId);
  if (!chat) {
    logger.debug(`${IMAGE_LOG} Generate: chat not found; no caller for placeholders`, { chatId });
    return undefined;
  }
  const seat = userSeatOf(chat.participants, chat.impersonatingParticipantIds);
  logger.debug(`${IMAGE_LOG} Generate: the user's seat for placeholders`, {
    chatId,
    participantId: seat?.id ?? null,
    impersonated: seat ? seat.controlledBy !== 'user' : false,
  });
  return seat?.id;
}

/**
 * The stage record's side channel (#595):
 * `GET ?action=generate-progress&id=<progressId>`. The generate POST answers
 * JSON (its pictures, or its failure record); the stages it passes through
 * travel here, buffered per id, so a reader opened a tick late misses none.
 */
async function handleGenerateProgress(req: Request) {
  const progressId = requestUrl(req).searchParams.get('id');
  if (!progressId) {
    return badRequest('Missing progress id');
  }
  logger.debug(`${IMAGE_LOG} Attaching a generate-progress reader`, { progressId });
  return operationProgressSseResponse<ImageGenerationStageEvent | CoreProgressEvent>(progressId, req);
}

/** Generate images with a stored profile, with placeholder expansion. */
async function handleGenerate(req: Request, { user, repos }: RequestContext, id: string) {
  const profile = await repos.imageProfiles.findById(id);
  if (!profile) {
    return notFound('Image profile');
  }

  const validated = generateImageSchema.parse(await req.json());
  if (validated.useScene && !validated.chatId) {
    return badRequest('"Use the scene" needs a chat (chatId)');
  }
  const callingParticipantId = validated.chatId ? await userSeatOfChat(repos, validated.chatId) : undefined;
  // The stage record's side channel: inert without a progressId.
  const progress = createOperationProgressEmitter(validated.progressId);
  logger.debug(`${IMAGE_LOG} Generate requested`, {
    profileId: id,
    chatId: validated.chatId ?? null,
    useScene: validated.useScene === true,
    fileForChat: validated.fileForChat !== false,
    overrideKeys: Object.keys(validated.parameters ?? {}),
    tracked: Boolean(validated.progressId),
  });

  const result = await runStoppable('image-generation', () => executeImageGenerationTool(
    {
      prompt: validated.prompt,
      count: validated.count,
      size: validated.size,
      quality: validated.quality,
      style: validated.style,
      aspectRatio: validated.aspectRatio,
      negativePrompt: validated.negativePrompt,
    },
    {
      userId: user.id,
      profileId: id,
      chatId: validated.chatId,
      callingParticipantId,
      // The user asked, not a character: the Lantern's notice says so.
      userRequested: true,
      ...(validated.fileForChat === false ? { fileForChat: false } : {}),
      ...(validated.parameters ? { parameterOverrides: validated.parameters } : {}),
      ...(validated.useScene ? { useScene: true } : {}),
      onStage: (stage) => progress.publish<ImageGenerationStageEvent>({
        kind: 'stage',
        stage,
        label: IMAGE_GENERATION_STAGE_LABELS[stage],
        ts: Date.now(),
      }),
    }
  ));

  if (!result.success) {
    logger.warn(`${IMAGE_LOG} Image generation failed`, {
      profileId: id,
      code: result.code,
      error: result.error,
      message: result.message,
      failure: result.failure,
    });
    progress.fail(result.message || 'Image generation failed');
    // The sentence (the provider's own reason, for a refusal) is what a person
    // reads; the machine code goes beside it, as the uncensored retry answers
    // (#630), and the attempt record beside both (#595).
    return errorResponse(publicErrorMessage(result.message || result.error || 'Image generation failed'), 400, {
      code: result.code,
      extra: {
        ...(result.failure ? { failure: result.failure } : {}),
        ...(result.provider ? { provider: result.provider } : {}),
        ...(result.model ? { model: result.model } : {}),
        ...(result.profileName ? { profileName: result.profileName } : {}),
      },
    });
  }

  logger.info(`${IMAGE_LOG} Image generation complete`, {
    profileId: id,
    imageCount: result.images?.length || 0,
    failedCount: result.failed ?? 0,
    durationMs: result.durationMs,
  });
  progress.finish();

  return successResponse({
    success: true,
    data: result.images,
    failed: result.failed ?? 0,
    expandedPrompt: result.expandedPrompt,
    metadata: {
      originalPrompt: validated.prompt,
      provider: result.provider,
      model: result.model,
      profileName: result.profileName,
      count: result.images?.length || 0,
      durationMs: result.durationMs,
      ...(result.routeTrail ? { routeTrail: result.routeTrail } : {}),
    },
  }, 201);
}

type ImageCollection = Api['/api/v1/image-profiles'];
type ImageItem = Api['/api/v1/image-profiles/[id]'];

export const imageProfileKind: ProfileKindDescriptor<ImageProfile, ImageProfileCreateInput, ImageProfileUpdateInput> = {
  kind: 'image',
  contract: { collection: API['/api/v1/image-profiles'], item: API['/api/v1/image-profiles/[id]'] },
  logPrefix: IMAGE_LOG,
  repo: imageProfileBase.repo,
  createSchema: ImageProfileCreateSchema,
  updateSchema: ImageProfileUpdateSchema,
  checks: {
    create: ['servedProvider', 'apiKey', 'name'],
    update: ['name', 'servedProvider', 'apiKey'],
  },
  // The plugin must be able to make an image provider of that name.
  providerRefusal(provider) {
    try {
      createImageProvider(provider);
      return null;
    } catch {
      return `Provider ${provider} is not available`;
    }
  },

  async prepareCreate(input) {
    return {
      ...input,
      apiKeyId: input.apiKeyId ?? null,
      baseUrl: input.baseUrl ?? null,
      tags: [],
    } as Omit<ImageProfile, 'id' | 'createdAt' | 'updatedAt'>;
  },

  listOrder: defaultFirstThenNewest,
  // `sortByCharacter`: profiles sharing the most tags with the character first.
  async listView(rows, req, { repos }): Promise<ImageProfileListRow[]> {
    const sortByCharacter = requestUrl(req).searchParams.get('sortByCharacter');
    if (!sortByCharacter) return rows;

    // The tags are on the row; a vault that cannot be read does not matter here.
    const character = await readOr(null, () => repos.characters.findByIdRaw(sortByCharacter), 'the profiles keep their usual order');
    const characterTagIds = new Set(character?.tags || []);
    const matching = (profile: EnrichedProfileRow<ImageProfile>) =>
      profile.tags.filter((t) => t !== null && characterTagIds.has(t.tagId));

    rows.sort((a, b) => {
      const aMatchingTags = matching(a).length;
      const bMatchingTags = matching(b).length;
      if (aMatchingTags === bMatchingTags) {
        return b.isDefault ? 1 : a.isDefault ? -1 : 0;
      }
      return bMatchingTags - aMatchingTags;
    });

    logger.debug(`${IMAGE_LOG} Sorted profiles for a character`, { characterFound: Boolean(character) });
    return rows.map((profile) => {
      const matchingTagsFiltered = matching(profile);
      return {
        ...profile,
        matchingTags: matchingTagsFiltered.map((t) => t.tag),
        matchingTagCount: matchingTagsFiltered.length,
      };
    });
  },

  shapes: { single: 'flat', deleted: { message: 'Image profile deleted successfully' } },
  failures: {
    list: 'Failed to fetch image profiles',
    get: 'Failed to fetch image profile',
    delete: 'Failed to delete image profile',
    updateReturnedNothing: 'Failed to update profile',
  },
  actions: {
    collection: {
      GET: {
        'list-providers': handleListImageProviders,
        'list-models': handleListImageModels,
        'options-schema': handleOptionsSchema,
        'generate-progress': handleGenerateProgress,
      } satisfies ProfileActionTable<ImageCollection['GET'], ProfileCollectionAction>,
      POST: {
        'validate-key': handleValidateKey,
        'lora-metadata': handleLoraMetadata,
      } satisfies ProfileActionTable<ImageCollection['POST'], ProfileCollectionAction>,
    },
    item: {
      POST: {
        loadFirst: false,
        handlers: { generate: handleGenerate } satisfies ProfileActionTable<ImageItem['POST'], ProfileIdItemAction>,
      },
    },
  },
};

// ============================================================================
// Embedding profiles
// ============================================================================

const EMBEDDING_LOG = '[Embedding Profiles v1]';

/**
 * Handle list-providers (kept for scripts and agents; the editor reads
 * `GET /api/v1/providers`): the names of the providers that serve
 * embeddings, as this action has always answered.
 */
async function handleListEmbeddingProviders() {
  try {
    const providers = listProviderNames('embedding');
    logger.debug(`${EMBEDDING_LOG} Listed embedding providers`, { count: providers.length });
    return successResponse({ providers });
  } catch (error) {
    logger.error(`${EMBEDDING_LOG} Error in list-providers`, {}, toError(error));
    return serverError('Failed to fetch embedding providers');
  }
}

/**
 * Handle fetch-models — kept for scripts and agents; the provider door's
 * embedding list asked of the provider alone (Ollama's `/api/tags` and the
 * like). A local server may sit behind a key: the caller names the stored key
 * by id, and the key itself never travels in the URL.
 */
async function handleFetchModels(req: Request, { repos }: RequestContext) {
  try {
    const { searchParams } = requestUrl(req);
    const provider = searchParams.get('provider')?.toUpperCase();

    if (!provider) {
      return badRequest('Provider is required');
    }

    const result = await listProviderModels(repos, {
      capability: 'embedding',
      provider,
      apiKeyId: searchParams.get('apiKeyId'),
      baseUrl: searchParams.get('baseUrl'),
      source: 'provider',
    });
    if (!result.ok) return errorResponse(result.message, result.status);

    logger.info(`${EMBEDDING_LOG} Fetched models from provider`, { provider, modelCount: result.list.count });
    return successResponse({ provider, models: result.list.modelsWithInfo });
  } catch (error) {
    logger.error(`${EMBEDDING_LOG} Error fetching models from provider`, {}, toError(error));
    return serverError('Failed to fetch models from provider');
  }
}

/**
 * Handle list-models — kept for scripts and agents; the provider door's
 * declared embedding list. Without a provider it lists every embedding
 * provider's models, grouped by provider.
 */
async function handleListEmbeddingModels(req: Request, { repos }: RequestContext) {
  try {
    const { searchParams } = requestUrl(req);
    const provider = searchParams.get('provider')?.toUpperCase();

    if (provider) {
      const result = await listProviderModels(repos, { capability: 'embedding', provider, source: 'builtin' });
      if (!result.ok) return errorResponse(result.message, result.status);
      return successResponse({ provider, models: result.list.modelsWithInfo });
    }

    // Every provider's declared models, grouped; a provider with none is left out.
    const allModels: Record<string, unknown[]> = {};
    for (const providerName of getEmbeddingProviders()) {
      const result = await listProviderModels(repos, { capability: 'embedding', provider: providerName, source: 'builtin' });
      if (result.ok && result.list.count > 0) {
        allModels[providerName] = result.list.modelsWithInfo;
      }
    }
    return successResponse(allModels);
  } catch (error) {
    logger.error(`${EMBEDDING_LOG} Error in list-models`, {}, toError(error));
    return serverError('Failed to fetch embedding models');
  }
}

/**
 * Handle test: embed one short text with the settings of a profile that has
 * not been saved; nothing is stored. Kept for scripts and agents; an adapter
 * over the provider door's embedding probe. A Built-in (TF-IDF) profile has no
 * provider to call and is fitted later from the instance's own text, so it
 * reports success without a call.
 */
async function handleTestEmbedding(req: Request, { repos }: RequestContext) {
  const input = EmbeddingProfileTestSchema.parse(await req.json());
  logger.debug(`${EMBEDDING_LOG} Test requested`, { provider: input.provider, modelName: input.modelName });

  const result = await probeProvider(repos, { capability: 'embedding', ...input });
  if (!result.ok) return errorResponse(result.message, result.status);
  if (!result.passed) return successResponse({ success: false, error: result.error });
  if (result.message) return successResponse({ success: true, message: result.message });
  return successResponse({ success: true, dimensions: result.dimensions });
}

/** Queue a vocabulary refit for a Built-in profile, and the re-embedding after it when it is the default. */
async function handleRefit(_req: Request, { repos }: RequestContext, id: string) {
  try {
    const profile = await repos.embeddingProfiles.findById(id);
    if (!profile) {
      return notFound('Embedding profile');
    }

    if (profile.provider !== 'BUILTIN') {
      return badRequest('Refit is only available for built-in embedding profiles. Use reindex action for external providers.');
    }

    const isDefault = await isDefaultEmbeddingProfile(id);
    logger.info(`${EMBEDDING_LOG} Manual refit triggered`, { profileId: id, isDefault });

    const jobId = await enqueueEmbeddingRefit({
      profileId: id,
      triggerReindex: true,
    });

    return successResponse({
      message: isDefault
        ? 'Vocabulary refit job enqueued'
        : 'Vocabulary refit job enqueued. This profile is not the default, so only its vocabulary is rebuilt and nothing is re-embedded.',
      jobId,
    });
  } catch (error) {
    logger.error(`${EMBEDDING_LOG} Error triggering refit`, { profileId: id }, toError(error));
    return serverError('Failed to trigger refit');
  }
}

/**
 * Queue re-embedding. Optional body `{ scope: 'all' | 'mismatched-dim' }`
 * (default `'all'`); `'mismatched-dim'` re-embeds only rows whose stored
 * vector size differs from the profile's target. Refused for a profile that is
 * not the default.
 */
async function handleReindex(req: Request, { repos }: RequestContext, id: string) {
  // The older callers POST with no body, which means 'all'.
  const { scope = 'all' } = reindexBodySchema.parse(await readJsonBody(req, {}));

  try {
    const profile = await repos.embeddingProfiles.findById(id);
    if (!profile) {
      return notFound('Embedding profile');
    }

    // Partial scope needs a target size: refuse early so the caller sees the
    // gap at the API boundary instead of inside the job.
    if (scope === 'mismatched-dim') {
      const target = profile.truncateToDimensions ?? profile.dimensions;
      if (!target || target <= 0) {
        return badRequest(
          `Profile ${id} has no truncateToDimensions or dimensions set, so 'mismatched-dim' has nothing to compare against. Use scope='all' instead.`,
        );
      }
    }

    if (!(await isDefaultEmbeddingProfile(id))) {
      logger.debug(`${EMBEDDING_LOG} Reindex refused: not the default profile`, { profileId: id });
      return badRequest(NOT_DEFAULT_PROFILE_MESSAGE);
    }

    logger.info(`${EMBEDDING_LOG} Manual reindex triggered`, { profileId: id, scope });

    // Full scope: invalidate every embedding status row up front so the UI's
    // pending counter reflects the work in flight. Partial scope leaves status
    // alone — the jobs mark the affected rows themselves.
    let invalidatedCount = 0;
    if (scope === 'all') {
      invalidatedCount = await invalidateAllEmbeddings(id);
    }

    const jobId = await enqueueEmbeddingReindexAll({
      profileId: id,
      scope,
    });

    return successResponse({
      message:
        scope === 'mismatched-dim'
          ? 'Partial re-embedding job enqueued — only rows whose stored vector dim differs from the profile target will be re-embedded.'
          : 'Re-embedding job enqueued',
      jobId,
      scope,
      invalidatedCount,
    });
  } catch (error) {
    logger.error(`${EMBEDDING_LOG} Error triggering reindex`, { profileId: id }, toError(error));
    return serverError('Failed to trigger reindex');
  }
}

/**
 * Queue slicing and renormalising stored vectors to the profile's truncated
 * size (Matryoshka; no provider call). Refused for a profile that is not the default.
 */
async function handleReapply(_req: Request, { repos }: RequestContext, id: string) {
  try {
    const profile = await repos.embeddingProfiles.findById(id);
    if (!profile) {
      return notFound('Embedding profile');
    }

    if (!profile.truncateToDimensions) {
      return badRequest(
        'Profile has no truncateToDimensions set. Re-apply only slices Matryoshka vectors; nothing to do.'
      );
    }

    if (!(await isDefaultEmbeddingProfile(id))) {
      logger.debug(`${EMBEDDING_LOG} Re-apply refused: not the default profile`, { profileId: id });
      return badRequest(NOT_DEFAULT_PROFILE_MESSAGE);
    }

    logger.info(`${EMBEDDING_LOG} Manual re-apply (Matryoshka) triggered`, {
      profileId: id,
      truncateToDimensions: profile.truncateToDimensions,
      normalizeL2: profile.normalizeL2,
    });

    const jobId = await enqueueEmbeddingReapplyProfile({
      profileId: id,
    });

    return successResponse({
      message: 'Embedding profile re-apply job enqueued. A backup of each affected database will be created before any rewrite.',
      jobId,
      targetDimensions: profile.truncateToDimensions,
    });
  } catch (error) {
    logger.error(`${EMBEDDING_LOG} Error triggering re-apply`, { profileId: id }, toError(error));
    return serverError('Failed to trigger re-apply');
  }
}

/** A new default: embed the help docs and everything else with it straight away. */
async function reembedForNewDefault(profile: EmbeddingProfile): Promise<void> {
  if (!profile.isDefault) return;
  try {
    await enqueueEmbeddingReindexAll({ profileId: profile.id });
    logger.info(`${EMBEDDING_LOG} Triggered initial embedding for new default profile`, { profileId: profile.id });
  } catch (embeddingError) {
    logger.warn(`${EMBEDDING_LOG} Failed to trigger initial embedding`, {
      profileId: profile.id,
      error: getErrorMessage(embeddingError),
    });
  }
}

/**
 * After an update: any change that alters which vectors the default profile
 * produces forces a full re-embed. There is one embedding standard per
 * instance, the default profile's output — so that includes a different
 * profile becoming the default, not just provider, model or size edits to the
 * one already default. A change of truncation alone is a local re-apply when
 * it narrows, and a full re-embed when it widens (vectors cannot grow).
 * Returns whether re-embedding was queued.
 */
async function reembedAfterUpdate(updatedProfile: EmbeddingProfile, existingProfile: EmbeddingProfile, patch: EmbeddingProfileUpdateInput): Promise<boolean> {
  const id = updatedProfile.id;
  const { provider, modelName, dimensions, truncateToDimensions, isDefault } = patch;
  const providerChanged = provider !== undefined && provider !== existingProfile.provider;
  const modelChanged = modelName !== undefined && modelName !== existingProfile.modelName;
  const dimensionsChanged =
    dimensions !== undefined && (dimensions ?? null) !== (existingProfile.dimensions ?? null);
  const becameDefault = isDefault === true && !existingProfile.isDefault;
  const truncateChanged =
    truncateToDimensions !== undefined &&
    (truncateToDimensions ?? null) !== (existingProfile.truncateToDimensions ?? null);

  const needsFullReindex =
    updatedProfile.isDefault &&
    (providerChanged || modelChanged || dimensionsChanged || becameDefault);

  if (needsFullReindex) {
    logger.info(`${EMBEDDING_LOG} Default embedding output changed, triggering re-embedding`, {
      profileId: id,
      providerChanged,
      modelChanged,
      dimensionsChanged,
      becameDefault,
      newProvider: updatedProfile.provider,
      newModel: updatedProfile.modelName,
    });

    await invalidateAllEmbeddings(id);

    if (updatedProfile.provider === 'BUILTIN') {
      // For BUILTIN, refit the vocabulary first (which triggers the reindex).
      await enqueueEmbeddingRefit({
        profileId: id,
        triggerReindex: true,
      });
    } else {
      await enqueueEmbeddingReindexAll({
        profileId: id,
      });
    }
  } else if (truncateChanged && updatedProfile.isDefault) {
    const oldEffective =
      existingProfile.truncateToDimensions ?? existingProfile.dimensions ?? null;
    const newTarget = updatedProfile.truncateToDimensions ?? null;
    if (newTarget !== null && oldEffective !== null && newTarget <= oldEffective) {
      logger.info(`${EMBEDDING_LOG} Truncation narrowed, triggering local re-apply`, { profileId: id, oldEffective, newTarget });
      await enqueueEmbeddingReapplyProfile({ profileId: id });
    } else {
      logger.info(`${EMBEDDING_LOG} Truncation widened, triggering full re-embedding`, { profileId: id, oldEffective, newTarget });
      await invalidateAllEmbeddings(id);
      await enqueueEmbeddingReindexAll({ profileId: id });
    }
  } else {
    logger.debug(`${EMBEDDING_LOG} Update leaves the default's output as it was; nothing queued`, { profileId: id });
  }

  return needsFullReindex || (truncateChanged && updatedProfile.isDefault);
}

type EmbeddingCollection = Api['/api/v1/embedding-profiles'];
type EmbeddingItem = Api['/api/v1/embedding-profiles/[id]'];

export const embeddingProfileKind: ProfileKindDescriptor<EmbeddingProfile, EmbeddingProfileCreateInput, EmbeddingProfileUpdateInput> = {
  kind: 'embedding',
  contract: { collection: API['/api/v1/embedding-profiles'], item: API['/api/v1/embedding-profiles/[id]'] },
  logPrefix: EMBEDDING_LOG,
  repo: embeddingProfileBase.repo,
  createSchema: EmbeddingProfileCreateSchema,
  updateSchema: EmbeddingProfileUpdateSchema,
  checks: {
    create: ['servedProvider', 'apiKey', 'name'],
    update: ['servedProvider', 'name', 'apiKey'],
  },
  // The schema takes any name (#511); an installed plugin must provide it.
  providerRefusal: embeddingProviderRefusal,

  async prepareCreate(input) {
    return {
      ...input,
      apiKeyId: input.apiKeyId ?? null,
      baseUrl: input.baseUrl ?? null,
      dimensions: input.dimensions ?? null,
      truncateToDimensions: input.truncateToDimensions ?? null,
      tags: [],
    } as Omit<EmbeddingProfile, 'id' | 'createdAt' | 'updatedAt'>;
  },

  async afterWrite({ profile, before, input }) {
    if (!before) {
      await reembedForNewDefault(profile);
      return;
    }
    const reembeddingTriggered = await reembedAfterUpdate(profile, before, input as EmbeddingProfileUpdateInput);
    // A key given to the profile releases its embedding jobs held for one (#648).
    if (profile.apiKeyId && profile.apiKeyId !== before.apiKeyId) {
      logger.debug(`${EMBEDDING_LOG} Profile given an API key; releasing jobs held for one`, { profileId: profile.id });
      await releaseEmbeddingJobsAwaitingKey();
    }
    return { reembeddingTriggered };
  },

  // A deleted profile's embedding status rows would otherwise stay forever (#624).
  async afterDelete({ profile, ctx }) {
    const removed = await ctx.repos.embeddingStatus.deleteByProfileId(profile.id);
    logger.debug(`${EMBEDDING_LOG} Removed the deleted profile's embedding status rows`, { profileId: profile.id, removed });
  },

  listOrder: defaultFirstThenNewest,
  // Each row's vocabulary stats (Built-in only) and embedding status counts.
  async listView(rows, _req, { repos }): Promise<EmbeddingProfileListRow[]> {
    return Promise.all(
      rows.map(async (profile) => {
        let vocabularyStats = null;
        if (profile.provider === 'BUILTIN') {
          const vocab = await readOr(null, () => repos.tfidfVocabularies.findByProfileId(profile.id), 'the row goes without its vocabulary figures');
          if (vocab) {
            vocabularyStats = {
              vocabularySize: vocab.vocabularySize,
              avgDocLength: vocab.avgDocLength,
              includeBigrams: vocab.includeBigrams,
              fittedAt: vocab.fittedAt,
            };
          }
        }

        let embeddingStats = null;
        try {
          const stats = await repos.embeddingStatus.getStatsByProfileId(profile.id);
          if (stats.total > 0) {
            embeddingStats = stats;
          }
        } catch (error) {
          // The stats are optional.
          logger.debug(`${EMBEDDING_LOG} Embedding stats unavailable`, { profileId: profile.id, error: getErrorMessage(error) });
        }

        return { ...profile, vocabularyStats, embeddingStats };
      })
    );
  },

  shapes: { single: 'flat', deleted: { message: 'Embedding profile deleted successfully' } },
  failures: {
    list: 'Failed to fetch embedding profiles',
    get: 'Failed to fetch embedding profile',
    delete: 'Failed to delete embedding profile',
    updateReturnedNothing: 'Failed to update profile',
    updateFailed: 'Failed to update embedding profile',
  },
  actions: {
    collection: {
      GET: {
        'list-models': handleListEmbeddingModels,
        'fetch-models': handleFetchModels,
        'list-providers': handleListEmbeddingProviders,
      } satisfies ProfileActionTable<EmbeddingCollection['GET'], ProfileCollectionAction>,
      POST: {
        test: handleTestEmbedding,
      } satisfies ProfileActionTable<EmbeddingCollection['POST'], ProfileCollectionAction>,
    },
    item: {
      POST: {
        loadFirst: false,
        handlers: {
          refit: handleRefit,
          reindex: handleReindex,
          reapply: handleReapply,
        } satisfies ProfileActionTable<EmbeddingItem['POST'], ProfileIdItemAction>,
      },
    },
  },
};
