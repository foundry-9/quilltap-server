/**
 * Image Profiles API v1 - Collection Endpoint
 *
 * GET /api/v1/image-profiles - List all image profiles for current user
 * POST /api/v1/image-profiles - Create a new image profile
 * POST /api/v1/image-profiles?action=validate-key - Validate an API key
 * GET /api/v1/image-profiles?action=list-models - List available image models
 * GET /api/v1/image-profiles?action=list-providers - List available image providers
 * GET /api/v1/image-profiles?action=options-schema - Per-provider (and per-model) image options schema
 * POST /api/v1/image-profiles?action=lora-metadata - Ask HuggingFace what it knows about a LoRA source
 */

import { NextRequest, NextResponse } from 'next/server';
import { createContextHandler, RequestContext, enrichWithApiKey, enrichWithTags } from '@/lib/api/middleware';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { successResponse, created, conflict, notFound, badRequest, serverError, errorResponse } from '@/lib/api/responses';
import { logger } from '@/lib/logger';
import { ImageProfileCreateSchema } from '@/lib/image-gen/image-profile-input';
import { apiKeyExists } from '@/lib/schemas/profile-input';
import { createImageProvider } from '@/lib/llm/plugin-factory';
import { providerRegistry } from '@/lib/plugins/provider-registry';
import { listProviderFacts } from '@/lib/plugins/provider-catalogue';
import { resolveLoraSupport } from '@/lib/image-gen/lora-support';
import { listProviderModels, probeProvider } from '@/lib/plugins/provider-door';
import { lookupHuggingFaceLora } from '@/lib/image-gen/huggingface-lookup';
import type { ImageLoraSupport, ProviderOptionsSchema } from '@quilltap/plugin-sdk';
import { API } from '@/lib/api/contract';
import { profileNameTakenMessage } from '@/lib/profiles/names';

/**
 * GET /api/v1/image-profiles
 * List all image profiles or get available models
 */
export const GET = createContextHandler(async (req, context) =>
  dispatchAction(
    req,
    API['/api/v1/image-profiles'].GET,
    {
      'list-providers': async () => handleListProviders(),
      'list-models': () => handleListModels(req, context),
      'options-schema': async () => handleOptionsSchema(req),
    },
    () => handleListProfiles(req, context)
  )
);

async function handleListProfiles(req: NextRequest, { repos }: RequestContext): Promise<NextResponse> {
  try {
    const { searchParams } = req.nextUrl;
    const sortByCharacter = searchParams.get('sortByCharacter');


    // Get all image profiles for user
    const profiles = await repos.imageProfiles.findAll();

    // Enrich with API key info and tags
    const enrichedProfiles = await Promise.all(
      profiles.map(async (profile) => {
        // Enrich with API key and tag details
        const apiKey = await enrichWithApiKey(profile.apiKeyId, repos);
        const tags = await enrichWithTags(profile.tags, repos);

        return {
          ...profile,
          apiKey,
          tags,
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

    // If sortByCharacter is specified, sort by matching tags
    if (sortByCharacter) {
      const character = await repos.characters.findById(sortByCharacter);
      const characterTagIds = new Set(character?.tags || []);

      const allTagIds = characterTagIds;

      enrichedProfiles.sort((a, b) => {
        const aMatchingTags = a.tags.filter(t => t !== null && allTagIds.has(t.tagId)).length;
        const bMatchingTags = b.tags.filter(t => t !== null && allTagIds.has(t.tagId)).length;

        if (aMatchingTags === bMatchingTags) {
          return b.isDefault ? 1 : a.isDefault ? -1 : 0;
        }

        return bMatchingTags - aMatchingTags;
      });

      const profilesWithMatches = enrichedProfiles.map(profile => {
        const matchingTagsFiltered = profile.tags.filter(t => t !== null && allTagIds.has(t.tagId));
        return {
          ...profile,
          matchingTags: matchingTagsFiltered.map(t => t!.tag),
          matchingTagCount: matchingTagsFiltered.length,
        };
      });

      return NextResponse.json({
        profiles: profilesWithMatches,
        count: profilesWithMatches.length,
      });
    }

    return NextResponse.json({
      profiles: enrichedProfiles,
      count: enrichedProfiles.length,
    });
  } catch (error) {
    logger.error('[Image Profiles v1] Error listing profiles', {}, error instanceof Error ? error : undefined);
    return serverError('Failed to fetch image profiles');
  }
}

/**
 * Handle list-models action — kept for scripts and agents; an adapter over
 * the provider door's image list (`listProviderModels`), with this action's
 * own body.
 */
async function handleListModels(req: NextRequest, context: RequestContext) {
  try {
    const { searchParams } = req.nextUrl;
    const provider = searchParams.get('provider');
    const apiKeyId = searchParams.get('apiKeyId');

    if (!provider) {
      return badRequest('Provider is required');
    }

    const result = await listProviderModels(context.repos, { capability: 'image', provider, apiKeyId });
    if (!result.ok) {
      return errorResponse(result.message, result.status);
    }
    const { list } = result;
    logger.debug('[Image Profiles v1] Listed image models', { provider, count: list.count, source: list.source });

    return NextResponse.json({
      provider: list.provider,
      models: list.models,
      supportedModels: list.supportedModels,
      source: list.source,
      loraSupport: list.loraSupport,
      ...(list.fetchError ? { fetchError: list.fetchError } : {}),
    });
  } catch (error) {
    logger.error('[Image Profiles v1] Error in list-models', {}, error instanceof Error ? error : undefined);
    return serverError('Failed to fetch models');
  }
}

/**
 * Handle options-schema action
 *
 * Asks the provider's plugin for the fields the image-profile editor should
 * render, for the selected model. The model matters here in a way it does not
 * on the LLM side: a gateway routing to hundreds of image models legitimately
 * answers with different legal sizes and a different `n` ceiling per model,
 * so the editor refetches whenever the model changes.
 *
 * A provider without the hook answers `null` and the editor falls back to its
 * legacy hand-written panel — same try/catch discipline as
 * `/api/v1/providers`, so a plugin that throws costs the user a warning line,
 * not a broken form.
 */
function handleOptionsSchema(req: NextRequest) {
  const { searchParams } = req.nextUrl;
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
    logger.warn('[Image Profiles v1] getImageProviderOptionsSchema threw', {
      provider,
      model,
      error: err instanceof Error ? err.message : String(err),
    });
    optionsSchema = null;
  }

  const support = resolveLoraSupport(provider, model);

  logger.debug('[Image Profiles v1] Served image options schema', {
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
 * Handle list-providers action (kept for scripts and agents; the editor reads
 * `GET /api/v1/providers`). An adapter over the provider catalogue with the
 * shape this action has always answered.
 */
function handleListProviders() {
  try {
    const imageProviders = listProviderFacts({ capability: 'image' }).map((facts) => ({
      value: facts.name,
      label: facts.displayName || facts.name,
      defaultModels: facts.imageModels.map((model) => model.id),
      // API keys are registered under provider names
      apiKeyProvider: facts.name,
      legacyNames: facts.legacyNames,
    }));
    logger.debug('[Image Profiles v1] Listed image providers', { count: imageProviders.length });
    return successResponse({
      providers: imageProviders,
      count: imageProviders.length,
    });
  } catch (error) {
    logger.error('[Image Profiles v1] Error in list-providers', {}, error instanceof Error ? error : undefined);
    return serverError('Failed to fetch providers');
  }
}

/**
 * Handle validate-key action — kept for scripts and agents; an adapter over
 * the provider door's image probe (a model list with the key), with this
 * action's own bodies.
 */
async function handleValidateKey(req: NextRequest, context: RequestContext) {
  try {
    const body = await req.json();
    const { provider, apiKeyId } = body;

    if (!provider) {
      return badRequest('Provider is required');
    }

    if (!apiKeyId) {
      return badRequest('API key ID is required');
    }

    const result = await probeProvider(context.repos, { capability: 'image', provider, apiKeyId });
    if (!result.ok) {
      // A key saved for another provider is refused with its own status; the
      // other refusals answer as this action always has.
      const status = result.reason === 'key-for-another-provider' ? result.status : 200;
      return NextResponse.json({ valid: false, message: result.message }, { status });
    }
    if (result.passed) {
      return NextResponse.json({ valid: true, message: result.message, modelCount: result.modelCount });
    }
    return NextResponse.json({ valid: false, message: result.error });
  } catch (error) {
    logger.error('[Image Profiles v1] Error in validate-key', {}, error instanceof Error ? error : undefined);
    return serverError('Failed to validate API key');
  }
}

/**
 * Handle lora-metadata action
 *
 * Asks HuggingFace what it knows about a LoRA source and hands the answer
 * back verbatim. It renders **no compatibility verdict** — see
 * `lib/image-gen/huggingface-lookup` for why guessing at one would be worse
 * than silence — so this is a read-out the user interprets, not a gate.
 *
 * POST rather than GET for one reason: the optional `hf_api_token` is a
 * credential, and a credential does not belong in a query string where it
 * would land in every access log between here and the browser.
 */
async function handleLoraMetadata(req: NextRequest) {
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

  // Failures answer 200 with `ok: false`: "HuggingFace would not tell us"
  // is a result the editor displays, not an error the form should treat as a
  // broken request.
  return successResponse(result);
}

/**
 * POST /api/v1/image-profiles - Create a new image profile
 * POST /api/v1/image-profiles?action=validate-key - Validate an API key
 * POST /api/v1/image-profiles?action=lora-metadata - Look up a LoRA source on HuggingFace
 */
export const POST = createContextHandler(async (req, context) =>
  dispatchAction(
    req,
    API['/api/v1/image-profiles'].POST,
    {
      'validate-key': () => handleValidateKey(req, context),
      'lora-metadata': () => handleLoraMetadata(req),
    },
    () => handleCreateProfile(req, context)
  )
);

async function handleCreateProfile(req: NextRequest, { repos }: RequestContext): Promise<NextResponse> {
  // A malformed body (the LoRA list included) is the middleware's 400.
  const input = ImageProfileCreateSchema.parse(await req.json());

  try {
    createImageProvider(input.provider);
  } catch {
    return badRequest(`Provider ${input.provider} is not available`);
  }

  if (!(await apiKeyExists(input.apiKeyId, repos))) {
    return notFound('API key');
  }

  // Names are unique within the kind, ignoring case and surrounding spaces;
  // the unique index is the backstop.
  if (await repos.imageProfiles.isNameTaken(input.name)) {
    logger.debug('[Image Profiles v1] Rejected a taken name on create', { name: input.name });
    return conflict(profileNameTakenMessage('image profile', input.name));
  }

  const profile = await repos.imageProfiles.create({
    ...input,
    apiKeyId: input.apiKeyId ?? null,
    baseUrl: input.baseUrl ?? null,
    tags: [],
  });

  // A new default stands alone: the others lose the flag in one statement.
  if (profile.isDefault) {
    await repos.imageProfiles.makeDefault(profile.id);
  }

  const apiKey = await enrichWithApiKey(profile.apiKeyId, repos);

  logger.info('[Image Profiles v1] Profile created', { profileId: profile.id, provider: profile.provider });

  return created({ ...profile, apiKey });
}
