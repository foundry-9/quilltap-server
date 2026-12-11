/**
 * Embedding Profiles API v1 - Collection Endpoint
 *
 * GET /api/v1/embedding-profiles - List all embedding profiles for current user
 * POST /api/v1/embedding-profiles - Create a new embedding profile
 * POST /api/v1/embedding-profiles?action=test - Embed one short text with an unsaved profile's settings
 * GET /api/v1/embedding-profiles?action=list-models - List available embedding models
 * GET /api/v1/embedding-profiles?action=fetch-models&provider=OLLAMA&baseUrl=...&apiKeyId=... - Fetch installed models from provider (apiKeyId optional, for a server that asks for a key)
 */

import { NextRequest, NextResponse } from 'next/server';
import { createContextHandler, RequestContext, enrichWithApiKey, enrichWithTags } from '@/lib/api/middleware';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { successResponse, created, notFound, badRequest, serverError, conflict, errorResponse } from '@/lib/api/responses';
import { logger } from '@/lib/logger';
import { EmbeddingProfileCreateSchema, EmbeddingProfileTestSchema } from '@/lib/embedding/embedding-profile-input';
import { apiKeyExists } from '@/lib/schemas/profile-input';
import {
  getEmbeddingProviders,
  getEmbeddingModels,
  getAllEmbeddingModels,
  embeddingProviderRefusal,
} from '@/lib/plugins/provider-validation';
import { providerRegistry } from '@/lib/plugins/provider-registry';
import { resolveProviderTarget } from '@/lib/plugins/provider-target';
import { listProviderNames } from '@/lib/plugins/provider-catalogue';
import { isLocalEmbeddingProvider } from '@quilltap/plugin-sdk';
import type { EmbeddingProfile } from '@/lib/schemas/profile.types';
import { API } from '@/lib/api/contract';

/**
 * GET /api/v1/embedding-profiles
 * List all embedding profiles for the authenticated user
 * GET /api/v1/embedding-profiles?action=list-models - List available models
 * GET /api/v1/embedding-profiles?action=list-providers - List available providers
 */
export const GET = createContextHandler(async (req, context) =>
  dispatchAction(
    req,
    API['/api/v1/embedding-profiles'].GET,
    {
      'list-models': () => handleListModels(req, context),
      'fetch-models': () => handleFetchModels(req, context),
      'list-providers': async () => handleListProviders(),
    },
    () => handleListProfiles(context)
  )
);

async function handleListProfiles({ repos }: RequestContext): Promise<NextResponse> {
  try {

    // Get all embedding profiles for user
    const profiles = await repos.embeddingProfiles.findAll();

    // Enrich with API key info, tags, vocabulary stats, and embedding stats
    const enrichedProfiles = await Promise.all(
      profiles.map(async (profile) => {
        // Enrich with API key and tag details
        const apiKey = await enrichWithApiKey(profile.apiKeyId, repos);
        const tags = await enrichWithTags(profile.tags, repos);

        // Get vocabulary stats for BUILTIN profiles
        let vocabularyStats = null;
        if (profile.provider === 'BUILTIN') {
          const vocab = await repos.tfidfVocabularies.findByProfileId(profile.id);
          if (vocab) {
            vocabularyStats = {
              vocabularySize: vocab.vocabularySize,
              avgDocLength: vocab.avgDocLength,
              includeBigrams: vocab.includeBigrams,
              fittedAt: vocab.fittedAt,
            };
          }
        }

        // Get embedding status stats
        let embeddingStats = null;
        try {
          const stats = await repos.embeddingStatus.getStatsByProfileId(profile.id);
          if (stats.total > 0) {
            embeddingStats = stats;
          }
        } catch {
          // Ignore errors - stats are optional
        }

        return {
          ...profile,
          apiKey,
          tags,
          vocabularyStats,
          embeddingStats,
        };
      })
    );

    // Sort by default first, then by creation date
    enrichedProfiles.sort((a, b) => {
      if (a.isDefault !== b.isDefault) {
        return b.isDefault ? 1 : -1;
      }
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });

    return NextResponse.json({
      profiles: enrichedProfiles,
      count: enrichedProfiles.length,
    });
  } catch (error) {
    logger.error('[Embedding Profiles v1] Error listing profiles', {}, error instanceof Error ? error : undefined);
    return serverError('Failed to fetch embedding profiles');
  }
}

/**
 * Handle list-providers action (kept for scripts and agents; the editor reads
 * `GET /api/v1/providers`). An adapter over the provider catalogue: the names
 * of the providers that serve embeddings, as this action has always answered.
 */
function handleListProviders() {
  try {
    const providers = listProviderNames('embedding');
    logger.debug('[Embedding Profiles v1] Listed embedding providers', { count: providers.length });
    return successResponse({ providers });
  } catch (error) {
    logger.error('[Embedding Profiles v1] Error in list-providers', {}, error instanceof Error ? error : undefined);
    return serverError('Failed to fetch embedding providers');
  }
}

/**
 * Handle fetch-models action
 * Dynamically fetches installed models from the provider (e.g., Ollama /api/tags)
 */
async function handleFetchModels(req: NextRequest, context: RequestContext) {
  try {
    const { searchParams } = req.nextUrl;
    const provider = searchParams.get('provider')?.toUpperCase();
    const baseUrl = searchParams.get('baseUrl') || undefined;

    if (!provider) {
      return badRequest('Provider is required');
    }

    const embeddingProviders = getEmbeddingProviders();
    if (!embeddingProviders.includes(provider)) {
      return badRequest('Invalid provider. Must be one of: ' + embeddingProviders.join(', '));
    }

    // Create the embedding provider instance
    let embeddingProvider;
    try {
      embeddingProvider = providerRegistry.createEmbeddingProvider(provider, baseUrl);
    } catch {
      return badRequest(`Provider ${provider} does not support embeddings`);
    }

    // Local providers (BUILTIN) don't fetch models dynamically
    if (isLocalEmbeddingProvider(embeddingProvider)) {
      return successResponse({ provider, models: [] });
    }

    // Fetch models dynamically
    if (!embeddingProvider.getAvailableModels) {
      return successResponse({ provider, models: [] });
    }

    // A local server may sit behind a key (a llama-server started with
    // --api-key). The caller names the stored key by id; the key itself never
    // travels in the URL.
    // A blank Base URL means the provider's own default address (the editor
    // says "Leave empty for default URL"), which the instance above already has.
    const target = await resolveProviderTarget(
      context.repos,
      { provider, apiKeyId: searchParams.get('apiKeyId'), baseUrl },
      { baseUrlOptional: true },
    );
    if (!target.ok) return errorResponse(target.message, target.status);
    const { apiKey } = target;
    logger.debug('[Embedding Profiles v1] Fetching models', { provider, hasApiKey: !!apiKey });

    const modelIds = await embeddingProvider.getAvailableModels(apiKey);

    // Get static model info for dimension hints
    const staticModels = getEmbeddingModels(provider);

    // Merge: use static info where available, otherwise return bare model IDs
    const models = modelIds.map(id => {
      const staticInfo = staticModels.find(m => m.id === id);
      return {
        id,
        name: staticInfo?.name || id,
        dimensions: staticInfo?.dimensions,
        description: staticInfo?.description,
        installed: true,
      };
    });

    logger.info('[Embedding Profiles v1] Fetched models from provider', {
      provider,
      baseUrl,
      modelCount: models.length,
    });

    return successResponse({ provider, models });
  } catch (error) {
    logger.error('[Embedding Profiles v1] Error fetching models from provider', {}, error instanceof Error ? error : undefined);
    return serverError('Failed to fetch models from provider');
  }
}

/**
 * Handle list-models action
 */
async function handleListModels(req: NextRequest, context: RequestContext) {
  try {
    const { searchParams } = req.nextUrl;
    const provider = searchParams.get('provider')?.toUpperCase();

    if (provider) {
      const embeddingProviders = getEmbeddingProviders();

      if (!embeddingProviders.includes(provider)) {return badRequest('Invalid provider. Must be one of: ' + embeddingProviders.join(', '));
      }

      const models = getEmbeddingModels(provider);// Cache the fetched embedding models in the database
      try {
        await context.repos.providerModels.upsertModelsForProvider(
          provider,
          models.map((m) => ({
            modelId: m.id,
            displayName: m.name,
          })),
          'embedding',
          undefined
        );
      } catch (cacheError) {
        logger.warn('[Embedding Profiles v1] Failed to cache embedding models', {
          error: cacheError instanceof Error ? cacheError.message : String(cacheError),
        });
      }

      return NextResponse.json({ provider, models });
    }

    // Return all models grouped by provider
    const allModels = getAllEmbeddingModels();// Cache all embedding models in the database
    try {
      for (const [providerName, models] of Object.entries(allModels)) {
        await context.repos.providerModels.upsertModelsForProvider(
          providerName,
          models.map((m) => ({
            modelId: m.id,
            displayName: m.name,
          })),
          'embedding',
          undefined
        );
      }
    } catch (cacheError) {
      logger.warn('[Embedding Profiles v1] Failed to cache all embedding models', {
        error: cacheError instanceof Error ? cacheError.message : String(cacheError),
      });
    }

    return NextResponse.json(allModels);
  } catch (error) {
    logger.error('[Embedding Profiles v1] Error in list-models', {}, error instanceof Error ? error : undefined);
    return serverError('Failed to fetch embedding models');
  }
}

/**
 * POST /api/v1/embedding-profiles - Create a new embedding profile
 */
async function handleCreateEmbeddingProfile(req: NextRequest, { repos }: RequestContext) {
  // A malformed body is the middleware's 400.
  const input = EmbeddingProfileCreateSchema.parse(await req.json());
  logger.debug('[Embedding Profiles v1] Create requested', { provider: input.provider, modelName: input.modelName });

  // The schema takes any name (#511); an installed plugin must provide it.
  const providerRefusal = embeddingProviderRefusal(input.provider);
  if (providerRefusal) {
    return badRequest(providerRefusal);
  }

  if (!(await apiKeyExists(input.apiKeyId, repos))) {
    return notFound('API key');
  }

  if (await repos.embeddingProfiles.findByName(input.name)) {
    return conflict('An embedding profile with this name already exists');
  }

  // If setting as default, unset other defaults
  if (input.isDefault) {
    await repos.embeddingProfiles.unsetAllDefaults();
  }

  const profile = await repos.embeddingProfiles.create({
    ...input,
    apiKeyId: input.apiKeyId ?? null,
    baseUrl: input.baseUrl ?? null,
    dimensions: input.dimensions ?? null,
    truncateToDimensions: input.truncateToDimensions ?? null,
    tags: [],
  });

  const apiKey = await enrichWithApiKey(profile.apiKeyId, repos);

  logger.info('[Embedding Profiles v1] Profile created', { profileId: profile.id, provider: profile.provider });

  // If this is a default profile, trigger help doc embedding immediately
  if (profile.isDefault) {
    try {
      const { enqueueEmbeddingReindexAll } = await import('@/lib/background-jobs/queue-service');
      await enqueueEmbeddingReindexAll({ profileId: profile.id });
      logger.info('[Embedding Profiles v1] Triggered initial embedding for new default profile', {
        profileId: profile.id,
      });
    } catch (embeddingError) {
      logger.warn('[Embedding Profiles v1] Failed to trigger initial embedding', {
        profileId: profile.id,
        error: embeddingError instanceof Error ? embeddingError.message : String(embeddingError),
      });
    }
  }

  return created({ ...profile, apiKey });
}

/**
 * POST /api/v1/embedding-profiles?action=test - Embed one short text with the
 * settings of a profile that has not been saved, so the setup wizard's Test
 * All can say the embedding step works rather than assume it. Nothing is
 * stored. A Built-in (TF-IDF) profile has no provider to call and is fitted
 * later from the instance's own text, so it reports success without a call.
 */
async function handleTestEmbedding(req: NextRequest, { user, repos }: RequestContext) {
  const input = EmbeddingProfileTestSchema.parse(await req.json());
  logger.debug('[Embedding Profiles v1] Test requested', { provider: input.provider, modelName: input.modelName });

  const providerRefusal = embeddingProviderRefusal(input.provider);
  if (providerRefusal) {
    return badRequest(providerRefusal);
  }

  if (input.provider === 'BUILTIN') {
    return successResponse({ success: true, message: 'Built-in embeddings need no connection.' });
  }

  if (!(await apiKeyExists(input.apiKeyId, repos))) {
    return notFound('API key');
  }

  const now = new Date().toISOString();
  const transientProfile = {
    id: '00000000-0000-4000-8000-000000000000',
    userId: user.id,
    name: 'Connection test',
    provider: input.provider,
    apiKeyId: input.apiKeyId ?? null,
    baseUrl: input.baseUrl ?? null,
    modelName: input.modelName,
    dimensions: input.dimensions ?? null,
    truncateToDimensions: null,
    normalizeL2: true,
    isDefault: false,
    tags: [],
    createdAt: now,
    updatedAt: now,
  } as EmbeddingProfile;

  try {
    const { generateEmbedding } = await import('@/lib/embedding/embedding-service');
    const result = await generateEmbedding('Quilltap embedding connection test', transientProfile);
    logger.debug('[Embedding Profiles v1] Test embedding succeeded', {
      provider: input.provider,
      modelName: input.modelName,
      dimensions: result.dimensions,
    });
    return successResponse({ success: true, dimensions: result.dimensions });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn('[Embedding Profiles v1] Test embedding failed', {
      provider: input.provider,
      modelName: input.modelName,
      error: message,
    });
    return successResponse({ success: false, error: message });
  }
}

// An undeclared ?action= is the request wrapper's 400, never a create (#219, #521).
export const POST = createContextHandler((req: NextRequest, ctx: RequestContext) =>
  dispatchAction(req, API['/api/v1/embedding-profiles'].POST, { test: () => handleTestEmbedding(req, ctx) }, () => handleCreateEmbeddingProfile(req, ctx))
);
