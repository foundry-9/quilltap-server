/**
 * Images API v1 - Collection Endpoint
 *
 * GET /api/v1/images - List images with optional filtering
 * POST /api/v1/images - Upload or import image
 * POST /api/v1/images?action=generate - Generate images with an image profile
 *   (`profileId` names an image profile; a connection profile id is refused)
 */

import { requestUrl } from '@/lib/api/request-url';
import { createContextHandler } from '@/lib/api/middleware';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { ImageRefusedError, uploadImage, importImageFromUrl, type ImageUploadResult } from '@/lib/images';
import { createImageProvider } from '@/lib/llm/plugin-factory';
import { ensurePluginsLoaded } from '@/lib/plugins/ensure-loaded';
import { trackActivity } from '@/lib/background-jobs/activity-registry';
import { logger } from '@/lib/logger';
import { guardLanternStore, writeLanternBackgroundToMountStore } from '@/lib/file-storage/lantern-store-bridge';
import { getInheritedTags } from '@/lib/files/tag-inheritance';
import { linkMetaFromFileRow } from '@/lib/files/link-meta-from-row';
import { z } from 'zod';
import { imageQualitySchema } from '@/lib/image-gen/quality';
import { successResponse, badRequest, errorResponse, serverError, type ApiResponse } from '@/lib/api/responses';
import { storeRefusalResponse } from '@/lib/api/stored-file-delete';
import type { CreatedImage, ImageCreatedResponse } from '@/lib/api/contract/responses/images';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import type { FileCategory, FileSource } from '@/lib/schemas/types';
import { resolveConciergeSettings } from '@/lib/concierge/resolver';
import { classifyContent as classifyDangerousContent } from '@/lib/services/dangerous-content/gatekeeper.service';
import { getCheapLLMProvider, DEFAULT_CHEAP_LLM_CONFIG, type CheapLLMConfig } from '@/lib/llm/cheap-llm';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';
import { convertToWebP } from '@/lib/files/webp-conversion';
import { makeLoggedImageAttempt } from '@/lib/image-gen/image-attempt';
import { NoPicturesError, storeEachPicture } from '@/lib/image-gen/store-each';
import { findUncensoredBadges } from '@/lib/photos/uncensored-images';
import { generateImageWithConciergeFailover } from '@/lib/services/dangerous-content/image-failover';
import { resolveImageProviderForDangerousContent } from '@/lib/services/dangerous-content/provider-routing.service';
import { describeKeyFailure, resolveProfileApiKey } from '@/lib/profiles/resolve-api-key';
import { imageProfileBase } from '@/lib/profiles/kind-descriptors';
import type { ConnectionProfile, ImageProfile } from '@/lib/schemas/types';
import { appendKnownThings, loadImageAtlasView, resolveAtlasImageReferences } from '@/lib/atlas/image-reference';
import { loadOutwardCast, ROOM_VIEWER } from '@/lib/characters/outward';
import type { Character } from '@/lib/schemas/character.types';
import { API } from '@/lib/api/contract';
import { storedFileUrl } from '@/lib/files/stored-file-ref';
import { storedFileNameOf, storedMimeTypeOf } from '@/lib/files/stored-file-records';
import { storedFileCaptions } from '@/lib/files/stored-file-caption';
import { listExportableLibraryFiles } from '@/lib/export/library-files';
import { MODEL_ROUTE_PREFERENCES, getInstanceSettings } from '@/lib/instance-settings';
import { pickProfile } from '@/lib/profiles/pick';

const importFromUrlSchema = z.object({
  url: z.url(),
  tags: z
    .array(
      z.object({
        tagType: z.enum(['CHARACTER', 'CHAT', 'THEME']),
        tagId: z.string(),
      })
    )
    .optional(),
});

const generateImageSchema = z.object({
  prompt: z.string().min(1).max(4000),
  /**
   * An IMAGE profile's id. A connection profile names a text model, which no
   * image provider draws with, so its id is refused with a 400 (#634).
   */
  profileId: z.uuid(),
  /**
   * The chat that asked for the image, when one did. Filed as a subject of
   * the new file beside the tag ids so a chat-scoped read (the chat file
   * listing, the chat gallery, the stale-chat collapse sweep) can see it. Matches the
   * contract the sibling entry point already keeps
   * (`POST /api/v1/image-profiles/[id]?action=generate`). See bug 130.
   */
  chatId: z.uuid().optional(),
  tags: z
    .array(
      z.object({
        tagType: z.enum(['CHARACTER', 'CHAT', 'THEME']),
        tagId: z.string(),
      })
    )
    .optional(),
  options: z
    .object({
      n: z.int().min(1).max(10).optional(),
      size: z.string().optional(),
      quality: imageQualitySchema.optional(),
      style: z.enum(['vivid', 'natural']).optional(),
      aspectRatio: z.string().optional(),
      /**
       * A shape rather than a size: resolved onto the provider's own mechanism
       * and outranking `size` / `aspectRatio`. The avatar picker sends
       * `portrait`, so an avatar is drawn tall whatever the provider calls it.
       */
      orientation: z.enum(['portrait', 'landscape', 'square']).optional(),
    })
    .optional(),
});

// ============================================================================
// GET Handler - List images
// ============================================================================

export const GET = createContextHandler(async (request, { user, repos }) => {
  try {

    const searchParams = requestUrl(request).searchParams;
    const tagId = searchParams.get('tagId');

    // Every stored picture: a live link whose meta says IMAGE, in any store
    // (refactor 4.17 Phase 8 part 2; what a `files` IMAGE row recorded
    // before, and rows written before then gave their links meta).
    let images = (await listExportableLibraryFiles(repos)).filter(({ meta }) => meta.category === 'IMAGE');

    // Filter by tag if provided
    if (tagId) {
      images = images.filter(({ meta }) => meta.tags.includes(tagId));
    }

    // Sort by createdAt descending
    images.sort((a, b) => new Date(b.link.createdAt).getTime() - new Date(a.link.createdAt).getTime());

    // Transform to match expected API response format
    const allCharacters = await repos.characters.findAll();

    // Build tag type lookup maps
    const characterIds = new Set(allCharacters.map(c => c.id));

    // The gallery's Uncensored badge: asked by content hash, like every gallery.
    const uncensored = await findUncensoredBadges(repos, images.map(({ link }) => link.sha256));
    // An imported picture's caption says where it came from.
    const captions = storedFileCaptions(images.map(({ link }) => link));
    logger.debug('[Images v1] Listing stored pictures by their links', { images: images.length, tagId });

    const data = images.map(({ link, meta }) => {
      const id = link.id;

      // Count characters using this image as default
      const charactersUsingAsDefault = allCharacters.filter(c => c.defaultImageId === id).length;

      // Count chat avatar overrides
      let chatAvatarOverrides = 0;
      for (const char of allCharacters) {
        if (char.avatarOverrides) {
          chatAvatarOverrides += char.avatarOverrides.filter(override => override.imageId === id).length;
        }
      }

      // Determine tag type for each tag ID
      const tags = meta.tags.map(tagId => {
        let tagType: 'CHARACTER' | 'CHAT' | 'THEME' = 'THEME';
        if (characterIds.has(tagId)) {
          tagType = 'CHARACTER';
        }
        return { tagId, tagType };
      });

      // Map source to old format
      const source = meta.source === 'UPLOADED' ? 'upload' :
                     meta.source === 'IMPORTED' ? 'import' :
                     meta.source === 'GENERATED' ? 'generated' : 'upload';

      const filepath = storedFileUrl(id);

      return {
        id,
        // No `files` row describes a picture stored from 4.18 on; the link id stands in.
        fileId: id,
        userId: user.id,
        filename: storedFileNameOf(link),
        filepath,
        url: meta.source === 'IMPORTED' ? captions.get(id) ?? null : null,
        mimeType: storedMimeTypeOf(link),
        size: link.fileSizeBytes,
        width: meta.width ?? null,
        height: meta.height ?? null,
        source,
        generationPrompt: meta.generationPrompt ?? null,
        generationModel: meta.generationModel ?? null,
        generationModeration: uncensored.get(link.sha256) ?? null,
        createdAt: link.createdAt,
        updatedAt: link.updatedAt,
        tags,
        _count: {
          charactersUsingAsDefault,
          chatAvatarOverrides,
        },
      };
    });

    return successResponse({ data });
  } catch (error) {
    logger.error('[Images v1] Error fetching images', {}, toError(error));
    return serverError('Failed to fetch images');
  }
});

// ============================================================================
// POST Handler - Upload/Import or Generate
// ============================================================================

export const POST = createContextHandler(async (request, { user, repos }) =>
  dispatchAction(
    request,
    API['/api/v1/images'].POST,
    {
      // Generation is synchronous here rather than queued, so it registers
      // with the activity registry to keep the "Img" chip honest (the
      // Concierge check inside counts under "Dgr" on its own).
      generate: () => trackActivity('image', () => handleGenerateImage(request, user, repos)),
    },
    // Default: upload or import image
    () => handleUploadOrImport(request, user, repos)
  )
);

// ============================================================================
// Helper: Generate Image
// ============================================================================

async function handleGenerateImage(request: Request, user: { id: string }, repos: any): Promise<ApiResponse> {
  const body = await request.json();
  const { prompt: typedPrompt, profileId, chatId, tags, options = {} } = generateImageSchema.parse(body);

  // The image profile the dialog chose. A connection profile's model is a
  // text model, so its id is refused by name rather than sent to the painter.
  let profile: ImageProfile | null = await repos.imageProfiles.findById(profileId);
  if (!profile) {
    const connection = await repos.connections.findById(profileId);
    logger.debug('[Images v1] Generate: no image profile by that id', {
      profileId,
      isConnectionProfile: !!connection,
    });
    return badRequest(connection
      ? `Profile "${connection.name}" is a connection profile, not an image profile; choose an image profile to generate images.`
      : 'Image profile not found');
  }

  // The key it sends: its stored key, or '' when its provider needs none.
  const key = await resolveProfileApiKey(repos, profile, imageProfileBase);
  if (!key.ok) {
    logger.debug('[Images v1] Generate: the image profile has no usable API key', {
      profileId,
      reason: key.reason,
    });
    return badRequest(key.reason === 'key-off'
      ? describeKeyFailure(key)
      : `Image profile "${profile.name}" does not have a valid API key configured`);
  }
  let apiKey = key.apiKey;

  // Before a provider is paid for pictures that could not be kept.
  try {
    await guardLanternStore('images.generate');
  } catch (error) {
    const refused = storeRefusalResponse(error, 'save the generated image', { userId: user.id });
    if (refused) return refused;
    throw error;
  }

  // Concierge settings, resolved WITH the chat when one asked, so a chat's own
  // Concierge state (Locked, Unmoderated) governs its pictures too.
  // No default stands in for either: when the chat or the settings cannot be
  // read, or the Concierge's or the background model's (which may read the
  // prompt first) are damaged, nobody can say who may be sent this, and no
  // picture is made.
  const chatForConcierge = chatId ? await repos.chats.findById(chatId) : null;
  const chatSettings = await getInstanceSettings({ require: MODEL_ROUTE_PREFERENCES });
  const conciergePolicy = resolveConciergeSettings(chatSettings, chatForConcierge);

  // The Atlas: the operator typed this prompt and no crafter runs, so a thing
  // it names is in the picture by their own word — its look is appended.
  // General, plus the chat's project when a chat asked. Never fails the call.
  let prompt = typedPrompt;
  try {
    const view = await loadImageAtlasView(repos, { projectId: chatForConcierge?.projectId ?? null, path: 'image-dialog' });
    if (view.entries.length > 0) {
      const workspace = (await repos.characters.findAll()) as Character[];
      // With a chat, every seat's outward names are people's too.
      const roomCast = chatForConcierge
        ? await loadOutwardCast(chatForConcierge, ROOM_VIEWER, { characters: workspace, charactersOnly: true })
        : null;
      const things = resolveAtlasImageReferences({ view, texts: [typedPrompt], people: workspace, cast: roomCast, path: 'image-dialog' });
      if (things.length > 0) {
        prompt = appendKnownThings(typedPrompt, things);
        logger.debug('[Images v1] Generate: appended Atlas things to the typed prompt', {
          chatId: chatId ?? null,
          things: things.map((t) => t.name),
        });
      }
    }
  } catch (error) {
    logger.warn('[Images v1] Could not read the Atlas for the prompt; using it as typed', {
      chatId: chatId ?? null,
      error: getErrorMessage(error),
    });
  }
  logger.debug('[Images v1] Generate: resolved Concierge policy', {
    chatId: chatId ?? null,
    conciergeSource: conciergePolicy.source,
    conciergeState: conciergePolicy.state,
    preScreen: conciergePolicy.preScreen.enabled,
    withChat: !!chatForConcierge,
  });

  // the Concierge integration: route an Unmoderated chat direct, or classify
  // the prompt and potentially reroute — to the uncensored IMAGE desk, as the
  // other image-profile paths do.
  try {
      if (conciergePolicy.routeDirect) {
        // The verdict is already in — no pre-screen to wait on.
        const direct = await resolveImageProviderForDangerousContent(profile, apiKey, conciergePolicy, user.id);
        if (direct.rerouted) {
          logger.info('[Images v1] Unmoderated chat routed direct to uncensored image profile', {
            userId: user.id,
            chatId: chatId ?? null,
            originalProfileId: profileId,
            uncensoredProfileId: direct.imageProfile.id,
            uncensoredProfileName: direct.imageProfile.name,
          });
          profile = direct.imageProfile;
          apiKey = direct.apiKey;
        } else {
          logger.debug('[Images v1] Unmoderated chat stays on its image profile', {
            userId: user.id,
            chatId: chatId ?? null,
            reason: direct.reason,
          });
        }
      }


      if (conciergePolicy.preScreen.enabled && conciergePolicy.preScreen.scanImagePrompts) {
        // Build cheap LLM selection for classification
        const allProfiles = await repos.connections.findAll();
        const cheapLLMConfig: CheapLLMConfig = chatSettings?.cheapLLMSettings ? {
          strategy: chatSettings.cheapLLMSettings.strategy,
          userDefinedProfileId: chatSettings.cheapLLMSettings.userDefinedProfileId ?? undefined,
          defaultCheapProfileId: chatSettings.cheapLLMSettings.defaultCheapProfileId ?? undefined,
          fallbackToLocal: chatSettings.cheapLLMSettings.fallbackToLocal,
        } : DEFAULT_CHEAP_LLM_CONFIG;

        const defaultProfile = pickProfile<ConnectionProfile>(allProfiles, { lastResort: 'first' });
        if (defaultProfile) {
          const cheapLLMSelection = getCheapLLMProvider(
            defaultProfile,
            cheapLLMConfig,
            allProfiles
          );

          const classification = await classifyDangerousContent(
            prompt,
            cheapLLMSelection,
            user.id,
            conciergePolicy
          );

          if (classification.verdict === 'unknown') {
            logger.warn('[Images v1] The image prompt could not be classified; it goes on as unflagged', {
              userId: user.id,
              chatId: chatId ?? null,
              why: classification.why,
            });
          } else if (classification.verdict === 'flagged') {
            logger.info('[Images v1] Front page image prompt classified as dangerous', {
              userId: user.id,
              score: classification.score,
              categories: classification.categories.map(c => c.category),
              conciergeSource: conciergePolicy.source,
            });

            // Where failover is allowed, try to find an uncensored image profile
            if (conciergePolicy.failoverAllowed) {
              const routed = await resolveImageProviderForDangerousContent(profile, apiKey, conciergePolicy, user.id);
              if (routed.rerouted) {
                logger.info('[Images v1] Rerouted to uncensored image profile', {
                  userId: user.id,
                  originalProfileId: profileId,
                  uncensoredProfileId: routed.imageProfile.id,
                  uncensoredProfileName: routed.imageProfile.name,
                });
                profile = routed.imageProfile;
                apiKey = routed.apiKey;
              } else {
                logger.warn('[Images v1] No uncensored image profile to reroute to, using original', {
                  userId: user.id,
                  reason: routed.reason,
                });
              }
            }
          }
        }
      }
    } catch (error) {
      // Fail safe — never block on the Concierge errors
      logger.error('[Images v1] the Concierge classification failed, continuing normally', {
        userId: user.id,
        error: getErrorMessage(error),
      });
    }

  // Fail fast when the chosen profile's provider cannot draw at all (a plugin
  // since removed).
  await ensurePluginsLoaded();
  try {
    createImageProvider(profile.provider);
  } catch {
    return badRequest(`${profile.provider} provider does not support image generation`);
  }

  // One call against one image profile, logged: the shared builder gives this
  // route the profile's stored defaults, LoRAs and residual options the same
  // way the Salon's `generate_image` does. An explicit size is honoured as
  // given unless the caller asked for a shape (`options.orientation`), which
  // the builder resolves per provider and lets outrank the size. One LLM log
  // row per profile tried, so the call (and any Concierge reroute) shows in
  // the chat's Inspector when a chat asked for it.
  const attempt = makeLoggedImageAttempt({
    userId: user.id,
    logType: 'IMAGE_GENERATION',
    prompt,
    primaryProfileId: profile.id,
    chatId: chatId ?? null,
    params: {
      overrides: {
        n: options.n,
        size: options.size,
        quality: options.quality,
        style: options.style,
        aspectRatio: options.aspectRatio,
      },
      orientation: options.orientation,
      logContext: { context: 'api.v1.images.generate' },
    },
  });

  // Generate through the Concierge's failover chokepoint; a refusal is
  // retried on the uncensored image understudy where the chat allows it.
  let failover;
  try {
    failover = await generateImageWithConciergeFailover(
      { profile, apiKey },
      attempt,
      {
        userId: user.id,
        chatId: chatId ?? null,
        purpose: 'dialog',
        conciergePolicy,
        chat: chatForConcierge,
        primaryVia: profile.id !== profileId ? 'concierge' : 'primary',
      },
    );
  } catch (error) {
    // The provider failed or refused and nobody painted it instead: answer
    // its own sentence, not a bare 500 (#630).
    const reason = getErrorMessage(error);
    logger.warn('[Images v1] Image generation failed', { profileId: profile.id, provider: profile.provider, error: reason });
    return errorResponse(`Image generation failed: ${publicErrorMessage(error)}`, 502);
  }
  const imageGenResponse = failover.result;
  if (failover.rerouted) {
    logger.info('[Images v1] Concierge rerouted a refused image request', {
      userId: user.id,
      originalProfileId: profile.id,
      answeringProfileId: failover.profile.id,
      answeringProvider: failover.profile.provider,
    });
    profile = failover.profile;
  }

  // Build linkedTo from the tags plus the chat that asked for the image.
  // Deduped: a caller passing both a CHAT tag and `chatId` must not link the
  // same id twice, which would double every inherited tag downstream.
  const linkedTo = Array.from(new Set([
    ...(tags?.map(t => t.tagId) ?? []),
    ...(chatId ? [chatId] : []),
  ]));
  logger.debug('[Images v1] Generate: resolved linkedTo', {
    profileId,
    chatId: chatId ?? null,
    tagCount: tags?.length ?? 0,
    linkedToCount: linkedTo.length,
  });

  // Store what can be stored: the call is paid for as a whole, and one empty
  // picture or one failed write does not cost the others.
  const { stored: savedImages, failed, reason } = await storeEachPicture(imageGenResponse.images, async (generatedImage, index) => {
    // Decode base64 to buffer
    const imageData = generatedImage.data || generatedImage.b64Json;
    if (!imageData) {
      throw new NoPicturesError();
    }
    const rawBuffer = Buffer.from(imageData, 'base64');

    // Get file extension from mime type
    const providerMime = generatedImage.mimeType || 'image/png';
    const mimeTypeParts = providerMime.split('/');
    const ext = mimeTypeParts[1] === 'jpeg' ? 'jpg' : mimeTypeParts[1] || 'png';
    const providerFilename = `generated_${Date.now()}_${index}.${ext}`;

    // Convert to WebP for consistent storage
    const converted = await convertToWebP(rawBuffer, providerMime, providerFilename);
    const imageBuffer = converted.buffer;
    const imageMimeType = converted.mimeType;

    // Generate unique filename and hash
    const sha256 = sha256OfBuffer(imageBuffer);
    const shortHash = sha256.substring(0, 8);
    const filename = `generated_${Date.now()}_${index}_${shortHash}.webp`;

    const category: FileCategory = 'IMAGE';
    const source: FileSource = 'GENERATED';

    // The picture goes to Lantern Backgrounds. The bridge refuses, with the
    // reason, when the store cannot take it, and nothing leaks into the
    // catch-all _general/ space.
    // Inherit tags from linked entities
    const inheritedTags = await getInheritedTags(linkedTo);
    // The picture's record is its link's meta (the moderation verdict among
    // it) and its subjects, written beside the link in the parent (refactor
    // 4.17 Phase 7); no `files` row (Phase 8 part 2).
    const pictureFields = {
      source,
      category,
      linkedTo,
      generationPrompt: prompt,
      generationModel: profile.modelName,
      generationRevisedPrompt: generatedImage.revisedPrompt || null,
      // Moderated, uncensored by choice, sent to the desk, or the understudy's.
      generationModeration: failover.moderation,
      tags: inheritedTags,
    };

    const written = await writeLanternBackgroundToMountStore({
      filename,
      content: imageBuffer,
      contentType: imageMimeType,
      subfolder: 'tool',
      ...linkMetaFromFileRow(pictureFields),
    });

    // The picture is addressed by its link (refactor 4.17, Phase 3). The
    // Lantern bridge transcodes bitmaps to WebP; the answer reports the
    // stored type and size, which vision providers check against the bytes.
    const filepath = storedFileUrl(written.linkId);
    logger.debug('[Images v1] Generated image stored', { linkId: written.linkId, sha256: written.sha256 });

    return {
      id: written.linkId,
      filename,
      filepath,
      url: filepath,
      mimeType: written.storedMimeType,
      size: written.sizeBytes,
      revisedPrompt: generatedImage.revisedPrompt,
      tags: tags || [],
    };
  });
  if (savedImages.length === 0) {
    const refused = storeRefusalResponse(reason, 'save the generated image', { userId: user.id });
    if (refused) return refused;
    logger.error('[Images v1] No generated picture could be stored', { profileId: profile.id, failed }, toError(reason));
    return errorResponse(
      reason instanceof NoPicturesError
        ? `Image generation failed: ${reason.message}`
        : 'The picture was made, but it could not be saved.',
      502,
    );
  }

  logger.info('[Images v1] Image generation complete', {
    userId: user.id,
    generatedCount: savedImages.length,
    failedCount: failed,
    generationModeration: failover.moderation,
  });

  return successResponse({
    data: savedImages,
    failed,
    metadata: {
      prompt,
      provider: profile.provider,
      model: profile.modelName,
      count: savedImages.length,
    },
  }, 201);
}

// ============================================================================
// Helper: Upload or Import Image
// ============================================================================

/**
 * The answer to a picture that was refused: a 400 with the reason when the
 * image library would not take it, and the store's own answer (a 409 for one in
 * a folder) when the store would not. Anything else (the store or the database
 * failed) is thrown on, so the middleware answers it as a 500.
 */
function refusedImageAnswer(error: unknown, how: 'import' | 'upload', userId: string): ApiResponse {
  const refused = storeRefusalResponse(error, `${how} image`, { userId });
  if (refused) return refused;
  if (!(error instanceof ImageRefusedError)) throw error;
  logger.warn('[Images v1] Image refused', { how, userId, reason: error.message });
  return badRequest(publicErrorMessage(error, 'The image could not be used'));
}

async function handleUploadOrImport(request: Request, user: { id: string }, repos: any): Promise<ApiResponse> {
  const contentType = request.headers.get('content-type') || '';

  // Handle URL import (JSON payload)
  if (contentType.includes('application/json')) {
    const body = await request.json();
    const { url, tags } = importFromUrlSchema.parse(body);

    // Build linkedTo array from tags
    const linkedTo = tags ? tags.map(t => t.tagId) : [];

    // Import image from URL (creates file entry automatically)
    let imageData: ImageUploadResult;
    try {
      imageData = await importImageFromUrl(url, user.id, linkedTo);
    } catch (error) {
      return refusedImageAnswer(error, 'import', user.id);
    }

    // Add tags to the stored file's meta (`imageData.id` is the link id)
    if (tags) {
      for (const tag of tags) {
        await repos.docMountLinkMeta.addTag(imageData.id, tag.tagId);
      }
      logger.debug('[Images v1] Tagged the stored image', { linkId: imageData.id, tags: tags.length });
    }

    logger.info('[Images v1] Image imported from URL', { imageId: imageData.id, userId: user.id });

    // Transform response - use filepath from ImageUploadResult
    const responseData: CreatedImage = {
      id: imageData.id,
      userId: user.id,
      filename: imageData.filename,
      filepath: imageData.filepath,
      url: url,
      mimeType: imageData.mimeType,
      size: imageData.size,
      width: imageData.width,
      height: imageData.height,
      source: 'import',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      tags: tags || [],
    };

    return successResponse<ImageCreatedResponse>({ data: responseData }, 201);
  }

  // Handle file upload (multipart/form-data)
  if (contentType.includes('multipart/form-data')) {
    const formData = await request.formData();
    const file = formData.get('file') as File | null;
    const tagsJson = formData.get('tags') as string | null;

    if (!file) {
      return badRequest('No file provided');
    }


    // Parse tags if provided
    let tags: Array<{ tagType: 'CHARACTER' | 'CHAT' | 'THEME'; tagId: string }> | undefined;
    if (tagsJson) {
      try {
        tags = JSON.parse(tagsJson);
      } catch {
        return badRequest('Invalid tags JSON');
      }
    }

    // Build linkedTo array from tags
    const linkedTo = tags ? tags.map(t => t.tagId) : [];

    // Upload image (creates file entry automatically)
    let imageData: ImageUploadResult;
    try {
      imageData = await uploadImage(file, user.id, linkedTo);
    } catch (error) {
      return refusedImageAnswer(error, 'upload', user.id);
    }

    // Add tags to the stored file's meta (`imageData.id` is the link id)
    if (tags) {
      for (const tag of tags) {
        await repos.docMountLinkMeta.addTag(imageData.id, tag.tagId);
      }
      logger.debug('[Images v1] Tagged the stored image', { linkId: imageData.id, tags: tags.length });
    }

    logger.info('[Images v1] Image uploaded', { imageId: imageData.id, userId: user.id });

    // Transform response - use filepath from ImageUploadResult
    const responseData: CreatedImage = {
      id: imageData.id,
      userId: user.id,
      filename: imageData.filename,
      filepath: imageData.filepath,
      url: null,
      mimeType: imageData.mimeType,
      size: imageData.size,
      width: imageData.width,
      height: imageData.height,
      source: 'upload',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      tags: tags || [],
    };

    return successResponse<ImageCreatedResponse>({ data: responseData }, 201);
  }

  return badRequest('Invalid content type');
}
