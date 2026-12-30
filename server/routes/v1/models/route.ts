/**
 * Models API v1
 *
 * GET /api/v1/models - List available models
 * GET /api/v1/models?provider=openai - Filter models by provider
 * POST /api/v1/models - List a provider's models for one kind of profile (`capability`: chat, the default; image; embedding)
 * POST /api/v1/models?action=probe - Ask a provider whether it answers, for one kind of profile
 * POST /api/v1/models?action=server-state - What a provider's own server holds (llama.cpp router)
 * POST /api/v1/models?action=load - Load a model into the server's memory
 * POST /api/v1/models?action=unload - Unload a model (or pause its download)
 * POST /api/v1/models?action=download - Ask the server to download a model
 * POST /api/v1/models?action=remove - Delete a model from the server's cache
 *
 * Lists and probes go through the provider door (`lib/plugins/provider-door.ts`).
 */

import { requestUrl } from '@/lib/api/request-url';
import { createContextHandler, type RequestContext } from '@/lib/api/middleware';
import { dispatchAction } from '@/lib/api/middleware/actions';
import {
  describeModelServer,
  providerManagesModels,
  runModelManagementAction,
  type ModelManagementAction,
} from '@/lib/llm/model-management';
import { logger } from '@/lib/logger';
import { ensurePluginsLoaded } from '@/lib/plugins/ensure-loaded';
import {
  successResponse,
  badRequest,
  errorResponse, type ApiResponse,
} from '@/lib/api/responses';
import { resolveProviderTarget } from '@/lib/plugins/provider-target';
import {
  listProviderModels,
  probeProvider,
  type ProviderCapability,
  type ProviderModelList,
} from '@/lib/plugins/provider-door';
import { z } from 'zod';
import { API } from '@/lib/api/contract';
import {
  listProviderModelsSchema,
  modelActionSchema,
  probeProviderSchema,
  providerTargetSchema,
} from '@/lib/api/contract/schemas/models';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';

// ============================================================================
// GET Handler
// ============================================================================

export const GET = createContextHandler(async (req, context) => {
  const { searchParams } = requestUrl(req);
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

/**
 * POST /api/v1/models
 * List a provider's models, or act on its model server
 */
export const POST = createContextHandler((req: Request, ctx: RequestContext) =>
  dispatchAction(
    req,
    API['/api/v1/models'].POST,
    {
      probe: () => handleProbe(req, ctx),
      'server-state': () => handleServerState(req, ctx),
      load: () => handleModelAction('load', req, ctx),
      unload: () => handleModelAction('unload', req, ctx),
      download: () => handleModelAction('download', req, ctx),
      remove: () => handleModelAction('remove', req, ctx),
    },
    () => handleListModels(req, ctx)
  )
);

/**
 * The list as this route answers it. A chat list keeps the four fields it
 * has always had; an image or embedding list adds where it came from and,
 * for images, the plugin's own list and LoRA support.
 */
function listBody(capability: ProviderCapability, list: ProviderModelList) {
  const base = {
    provider: list.provider,
    models: list.models,
    modelsWithInfo: list.modelsWithInfo,
    count: list.count,
  };
  if (capability === 'chat') return base;
  return {
    ...base,
    source: list.source,
    ...(list.supportedModels ? { supportedModels: list.supportedModels } : {}),
    ...(list.loraSupport ? { loraSupport: list.loraSupport } : {}),
    ...(list.fetchError ? { fetchError: list.fetchError } : {}),
  };
}

async function handleListModels(req: Request, { repos }: RequestContext) {
  const { capability = 'chat', ...input } = listProviderModelsSchema.parse(await req.json());
  const result = await listProviderModels(repos, { capability, ...input });
  if (!result.ok) return errorResponse(result.message, result.status);
  logger.debug('[Models v1] Listed provider models', {
    capability,
    provider: result.list.provider,
    count: result.list.count,
    source: result.list.source,
  });
  return successResponse(listBody(capability, result.list));
}

/**
 * POST /api/v1/models?action=probe
 * A refused request is a 4xx `{ error }`; a provider that was asked answers
 * 200 with `ok` saying whether it passed.
 */
async function handleProbe(req: Request, { repos }: RequestContext) {
  const { capability = 'chat', ...input } = probeProviderSchema.parse(await req.json());
  const result = await probeProvider(repos, { capability, ...input });
  if (!result.ok) return errorResponse(result.message, result.status);
  logger.debug('[Models v1] Probe answered', { capability, provider: result.provider, passed: result.passed });
  if (!result.passed) {
    return successResponse({ ok: false, capability, provider: result.provider, error: result.error });
  }
  const { ok: _ok, passed: _passed, provider, ...details } = result;
  return successResponse({ ok: true, capability, provider, ...details });
}

// ============================================================================
// Model management (a provider's own server: llama.cpp in router mode)
// ============================================================================

type ModelServerTarget = { provider: string; apiKey: string; baseUrl: string | undefined };

/**
 * Check a model-management request names a provider that can manage models,
 * and resolve its target (`resolveProviderTarget`). Returns the response to
 * send when it cannot go ahead.
 */
async function resolveModelServer(
  input: z.infer<typeof providerTargetSchema>,
  { repos }: RequestContext
): Promise<ModelServerTarget | ApiResponse> {
  await ensurePluginsLoaded();
  const provider = input.provider.toUpperCase();
  if (!providerManagesModels(provider)) {
    return badRequest(`${provider} does not manage models`);
  }
  const target = await resolveProviderTarget(repos, input);
  if (!target.ok) return errorResponse(target.message, target.status);
  return { provider: target.provider, apiKey: target.apiKey, baseUrl: target.baseUrl };
}

/**
 * POST /api/v1/models?action=server-state
 * The models a provider's server holds and what each is doing. A server that
 * cannot manage models answers `manageable: false` with the reason; a server
 * that cannot be reached is a 400 carrying the provider's own sentence.
 */
async function handleServerState(req: Request, ctx: RequestContext) {
  const target = await resolveModelServer(providerTargetSchema.parse(await req.json()), ctx);
  if (target instanceof Response) return target;
  try {
    const state = await describeModelServer(target.provider, target.apiKey, target.baseUrl);
    return successResponse({ provider: target.provider, ...state });
  } catch (error) {
    const message = getErrorMessage(error);
    logger.warn('[Models v1] Could not read model server state', { provider: target.provider, error: message });
    return badRequest(publicErrorMessage(error));
  }
}

/**
 * POST /api/v1/models?action=load|unload|download|remove
 * Ask the provider's server to act on one model. A download returns as soon
 * as the server accepts it; progress is read with `server-state`.
 */
async function handleModelAction(action: ModelManagementAction, req: Request, ctx: RequestContext) {
  const input = modelActionSchema.parse(await req.json());
  const target = await resolveModelServer(input, ctx);
  if (target instanceof Response) return target;
  try {
    await runModelManagementAction(action, target.provider, target.apiKey, target.baseUrl, input.model);
    logger.info('[Models v1] Model action accepted', { provider: target.provider, action, model: input.model });
    return successResponse({ success: true, provider: target.provider, action, model: input.model });
  } catch (error) {
    const message = getErrorMessage(error);
    logger.warn('[Models v1] Model action failed', { provider: target.provider, action, model: input.model, error: message });
    return badRequest(publicErrorMessage(error));
  }
}
