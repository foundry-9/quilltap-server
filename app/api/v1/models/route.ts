/**
 * Models API v1
 *
 * GET /api/v1/models - List available models
 * GET /api/v1/models?provider=openai - Filter models by provider
 * POST /api/v1/models - Fetch models from a specific provider
 * POST /api/v1/models?action=server-state - What a provider's own server holds (llama.cpp router)
 * POST /api/v1/models?action=load - Load a model into the server's memory
 * POST /api/v1/models?action=unload - Unload a model (or pause its download)
 * POST /api/v1/models?action=download - Ask the server to download a model
 * POST /api/v1/models?action=remove - Delete a model from the server's cache
 */

import { NextRequest, NextResponse } from 'next/server';
import { createContextHandler, type RequestContext } from '@/lib/api/middleware';
import { dispatchAction } from '@/lib/api/middleware/actions';
import {
  describeModelServer,
  providerManagesModels,
  runModelManagementAction,
  type ModelManagementAction,
} from '@/lib/llm/model-management';
import { logger } from '@/lib/logger';
import {
  successResponse,
  badRequest,
  notFound,
} from '@/lib/api/responses';
import { providerRegistry } from '@/lib/plugins/provider-registry';
import { createLLMProvider } from '@/lib/llm';
import { requiresBaseUrl, requiresApiKey } from '@/lib/plugins/provider-validation';
import { z } from 'zod';

// ============================================================================
// GET Handler
// ============================================================================

export const GET = createContextHandler(async (req, context) => {
  const { searchParams } = req.nextUrl;
  const providerFilter = searchParams.get('provider');
  const { repos } = context;

  // Get cached models from the database
  const allModels = providerFilter
    ? await repos.providerModels.findByProvider(providerFilter)
    : await repos.providerModels.findAll();

  logger.info('[Models v1] Listed cached models', {
    count: allModels.length,
    provider: providerFilter,
  });

  return successResponse({
    models: allModels,
    count: allModels.length,
    // Only the provider filter exists: a cached model row records no vision
    // or streaming capability, so `hasVision` / `hasStreaming` were echoed
    // here and never applied.
    filters: {
      provider: providerFilter,
    },
    cached: true,
  });
});

// ============================================================================
// POST Handler
// ============================================================================

// Validation schema
const getModelsSchema = z.object({
  provider: z.string().min(1, 'Provider is required'),
  apiKeyId: z.string().optional(),
  baseUrl: z.string().optional(),
});

/**
 * POST /api/v1/models
 * Fetch available models from a specific provider
 */
export const POST = createContextHandler((req: NextRequest, ctx: RequestContext) =>
  dispatchAction(
    req,
    {
      'server-state': () => handleServerState(req, ctx),
      load: () => handleModelAction('load', req, ctx),
      unload: () => handleModelAction('unload', req, ctx),
      download: () => handleModelAction('download', req, ctx),
      remove: () => handleModelAction('remove', req, ctx),
    },
    () => handleFetchModels(req, ctx)
  )
);

async function handleFetchModels(req: NextRequest, { user, repos }: RequestContext) {
  const body = await req.json();
  const { provider, apiKeyId, baseUrl } = getModelsSchema.parse(body);

  // Get API key if provided (security: verify ownership)
  let decryptedKey = '';
  if (apiKeyId) {
    const apiKey = await repos.connections.findApiKeyByIdAndUserId(apiKeyId, user.id);

    if (!apiKey) {
      return notFound('API key not found');
    }

    decryptedKey = apiKey.key_value;
  }

  // Validate baseUrl requirements
  if (requiresBaseUrl(provider) && !baseUrl) {
    return badRequest(`Base URL is required for ${provider} provider`);
  }

  // Validate API key requirements
  if (requiresApiKey(provider) && !decryptedKey) {
    return badRequest(`API key is required for ${provider} provider`);
  }

  // Create LLM provider instance
  const llmProvider = await createLLMProvider(provider, baseUrl);

  // Get available models
  const models = await llmProvider.getAvailableModels(decryptedKey);

  // Get model metadata if supported
  const modelMetadata = llmProvider.getModelsWithMetadata
    ? await llmProvider.getModelsWithMetadata(decryptedKey)
    : [];

  // Get static model info from the plugin
  const plugin = providerRegistry.getProvider(provider);
  const staticModelInfo = plugin?.getModelInfo?.() || [];

  // Build response with model info
  const modelsWithInfo = models.map(modelId => {
    const metadata = modelMetadata.find(m => m.id === modelId)
      || (llmProvider.getModelMetadata ? llmProvider.getModelMetadata(modelId) : undefined);
    const staticInfo = staticModelInfo.find(m => m.id === modelId);
    return {
      id: modelId,
      displayName: metadata?.displayName,
      warnings: metadata?.warnings,
      deprecated: metadata?.deprecated,
      experimental: metadata?.experimental,
      missingCapabilities: metadata?.missingCapabilities,
      maxOutputTokens: staticInfo?.maxOutputTokens,
      contextWindow: staticInfo?.contextWindow,
      // Thinking facts travel with the model so the connection-profile editor
      // can seed the multi-character prefill box the way the server would
      // (bug 85). `thinksByDefault` is the load-bearing one: a model that
      // reasons unasked is one the user never opted into.
      supportsThinking: staticInfo?.supportsThinking,
      thinksByDefault: staticInfo?.thinksByDefault,
    };
  });

  // Cache the fetched models in the database
  try {
    await repos.providerModels.upsertModelsForProvider(
      provider,
      modelsWithInfo.map(m => ({
        modelId: m.id,
        displayName: m.displayName,
        contextWindow: m.contextWindow,
        maxOutputTokens: m.maxOutputTokens,
        deprecated: m.deprecated,
        experimental: m.experimental,
      })),
      'chat',
      baseUrl
    );
  } catch (cacheError) {
    logger.warn('[Models v1] Failed to cache models', {
      provider,
      error: cacheError instanceof Error ? cacheError.message : String(cacheError),
    });
  }

  return successResponse({
    provider,
    models,
    modelsWithInfo,
    count: models.length,
  });
}

// ============================================================================
// Model management (a provider's own server: llama.cpp in router mode)
// ============================================================================

const modelServerSchema = z
  .object({
    provider: z.string().min(1, 'Provider is required'),
    apiKeyId: z.string().nullable().optional(),
    baseUrl: z.string().nullable().optional(),
  })
  .strict();

const modelActionSchema = modelServerSchema
  .extend({ model: z.string().trim().min(1, 'Model is required') })
  .strict();

type ModelServerTarget = { provider: string; apiKey: string; baseUrl: string | undefined };

/**
 * Check a model-management request names a provider that can manage models,
 * and resolve the stored key it names. Returns the response to send when it
 * cannot go ahead.
 */
async function resolveModelServer(
  input: z.infer<typeof modelServerSchema>,
  { user, repos }: RequestContext
): Promise<ModelServerTarget | NextResponse> {
  const provider = input.provider.toUpperCase();
  if (!providerManagesModels(provider)) {
    return badRequest(`${provider} does not manage models`);
  }
  const baseUrl = input.baseUrl || undefined;
  if (requiresBaseUrl(provider) && !baseUrl) {
    return badRequest(`Base URL is required for ${provider} provider`);
  }
  let apiKey = '';
  if (input.apiKeyId) {
    const keyRow = await repos.connections.findApiKeyByIdAndUserId(input.apiKeyId, user.id);
    if (!keyRow) {
      return notFound('API key not found');
    }
    apiKey = keyRow.key_value;
  }
  return { provider, apiKey, baseUrl };
}

/**
 * POST /api/v1/models?action=server-state
 * The models a provider's server holds and what each is doing. A server that
 * cannot manage models answers `manageable: false` with the reason; a server
 * that cannot be reached is a 400 carrying the provider's own sentence.
 */
async function handleServerState(req: NextRequest, ctx: RequestContext) {
  const target = await resolveModelServer(modelServerSchema.parse(await req.json()), ctx);
  if (target instanceof NextResponse) return target;
  try {
    const state = await describeModelServer(target.provider, target.apiKey, target.baseUrl);
    return successResponse({ provider: target.provider, ...state });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn('[Models v1] Could not read model server state', { provider: target.provider, error: message });
    return badRequest(message);
  }
}

/**
 * POST /api/v1/models?action=load|unload|download|remove
 * Ask the provider's server to act on one model. A download returns as soon
 * as the server accepts it; progress is read with `server-state`.
 */
async function handleModelAction(action: ModelManagementAction, req: NextRequest, ctx: RequestContext) {
  const input = modelActionSchema.parse(await req.json());
  const target = await resolveModelServer(input, ctx);
  if (target instanceof NextResponse) return target;
  try {
    await runModelManagementAction(action, target.provider, target.apiKey, target.baseUrl, input.model);
    logger.info('[Models v1] Model action accepted', { provider: target.provider, action, model: input.model });
    return successResponse({ success: true, provider: target.provider, action, model: input.model });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn('[Models v1] Model action failed', { provider: target.provider, action, model: input.model, error: message });
    return badRequest(message);
  }
}
