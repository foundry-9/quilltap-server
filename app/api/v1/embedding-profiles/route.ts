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
import { getEmbeddingProviders, embeddingProviderRefusal } from '@/lib/plugins/provider-validation';
import { listProviderNames } from '@/lib/plugins/provider-catalogue';
import { listProviderModels, probeProvider } from '@/lib/plugins/provider-door';
import { API } from '@/lib/api/contract';
import { profileNameTakenMessage } from '@/lib/profiles/names';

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
 * Handle fetch-models action — kept for scripts and agents; an adapter over
 * the provider door's embedding list asked of the provider alone (Ollama's
 * `/api/tags` and the like). A local server may sit behind a key (a
 * llama-server started with --api-key): the caller names the stored key by
 * id, and the key itself never travels in the URL.
 */
async function handleFetchModels(req: NextRequest, context: RequestContext) {
  try {
    const { searchParams } = req.nextUrl;
    const provider = searchParams.get('provider')?.toUpperCase();

    if (!provider) {
      return badRequest('Provider is required');
    }

    const result = await listProviderModels(context.repos, {
      capability: 'embedding',
      provider,
      apiKeyId: searchParams.get('apiKeyId'),
      baseUrl: searchParams.get('baseUrl'),
      source: 'provider',
    });
    if (!result.ok) return errorResponse(result.message, result.status);

    logger.info('[Embedding Profiles v1] Fetched models from provider', {
      provider,
      modelCount: result.list.count,
    });
    return successResponse({ provider, models: result.list.modelsWithInfo });
  } catch (error) {
    logger.error('[Embedding Profiles v1] Error fetching models from provider', {}, error instanceof Error ? error : undefined);
    return serverError('Failed to fetch models from provider');
  }
}

/**
 * Handle list-models action — kept for scripts and agents; an adapter over
 * the provider door's declared embedding list. Without a provider it lists
 * every embedding provider's models, grouped by provider.
 */
async function handleListModels(req: NextRequest, context: RequestContext) {
  try {
    const { searchParams } = req.nextUrl;
    const provider = searchParams.get('provider')?.toUpperCase();

    if (provider) {
      const result = await listProviderModels(context.repos, { capability: 'embedding', provider, source: 'builtin' });
      if (!result.ok) return errorResponse(result.message, result.status);
      return NextResponse.json({ provider, models: result.list.modelsWithInfo });
    }

    // Every provider's declared models, grouped; a provider with none is left out.
    const allModels: Record<string, unknown[]> = {};
    for (const providerName of getEmbeddingProviders()) {
      const result = await listProviderModels(context.repos, { capability: 'embedding', provider: providerName, source: 'builtin' });
      if (result.ok && result.list.count > 0) {
        allModels[providerName] = result.list.modelsWithInfo;
      }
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

  // Names are unique within the kind, ignoring case and surrounding spaces;
  // the unique index is the backstop.
  if (await repos.embeddingProfiles.isNameTaken(input.name)) {
    logger.debug('[Embedding Profiles v1] Rejected a taken name on create', { name: input.name });
    return conflict(profileNameTakenMessage('embedding profile', input.name));
  }

  const profile = await repos.embeddingProfiles.create({
    ...input,
    apiKeyId: input.apiKeyId ?? null,
    baseUrl: input.baseUrl ?? null,
    dimensions: input.dimensions ?? null,
    truncateToDimensions: input.truncateToDimensions ?? null,
    tags: [],
  });

  // A new default stands alone: the others lose the flag in one statement.
  if (profile.isDefault) {
    await repos.embeddingProfiles.makeDefault(profile.id);
  }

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
 * settings of a profile that has not been saved; nothing is stored. Kept for
 * scripts and agents; an adapter over the provider door's embedding probe. A
 * Built-in (TF-IDF) profile has no provider to call and is fitted later from
 * the instance's own text, so it reports success without a call.
 */
async function handleTestEmbedding(req: NextRequest, { repos }: RequestContext) {
  const input = EmbeddingProfileTestSchema.parse(await req.json());
  logger.debug('[Embedding Profiles v1] Test requested', { provider: input.provider, modelName: input.modelName });

  const result = await probeProvider(repos, { capability: 'embedding', ...input });
  if (!result.ok) return errorResponse(result.message, result.status);
  if (!result.passed) return successResponse({ success: false, error: result.error });
  if (result.message) return successResponse({ success: true, message: result.message });
  return successResponse({ success: true, dimensions: result.dimensions });
}

// An undeclared ?action= is the request wrapper's 400, never a create (#219, #521).
export const POST = createContextHandler((req: NextRequest, ctx: RequestContext) =>
  dispatchAction(req, API['/api/v1/embedding-profiles'].POST, { test: () => handleTestEmbedding(req, ctx) }, () => handleCreateEmbeddingProfile(req, ctx))
);
