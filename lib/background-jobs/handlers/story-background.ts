/**
 * Story Background Generation Job Handler
 *
 * Handles STORY_BACKGROUND_GENERATION background jobs by generating
 * atmospheric landscape images based on chat context and characters.
 */

import { BackgroundJob } from '@/lib/schemas/types';
import { getRepositories } from '@/lib/repositories/factory';
import { readOr } from '@/lib/database/repositories/read-or';
import { describeKeyFailure, resolveProfileApiKey } from '@/lib/profiles/resolve-api-key';
import { fileStorageManager } from '@/lib/file-storage/manager';
import { writeLanternBackgroundToMountStore } from '@/lib/file-storage/lantern-store-bridge';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import type { StoryBackgroundGenerationPayload } from '../queue-service';
import {
  generateImageWithConciergeFailover,
  getConciergeTrail,
} from '@/lib/services/dangerous-content/image-failover';
import { decodeProviderImage, makeLoggedImageAttempt, type ImageAttempt } from '@/lib/image-gen/image-attempt';
import {
  linkMetaForGenerated,
  type GeneratedPicture,
  type StoredImageBytes,
} from '@/lib/files/generated-file-row';
import {
  postLanternImageNotification,
  postLanternPictureNotKept,
  postLanternRefusalNotification,
  readLanternImageAlert,
} from '@/lib/services/lantern-notifications/writer';
import { composeRetryRouteTrail } from '@/lib/services/dangerous-content/retry-uncensored';
import { prepareScenePicture } from '@/lib/services/scene-picture/prepare';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { guardBackdropStore } from '@/lib/file-storage/backdrop-store';
import { isStoreShut } from '@/lib/mount-index/file-op-error';

/** What the operator is told was not painted. */
const BACKDROP = 'the backdrop of this chat';

/**
 * Handle a story background generation job
 */
export async function handleStoryBackgroundGeneration(job: BackgroundJob): Promise<void> {
  const payload = job.payload as unknown as StoryBackgroundGenerationPayload;
  const repos = getRepositories();

  logger.info('[StoryBackground] Starting background generation', {
    context: 'background-jobs.story-background',
    jobId: job.id,
    chatId: payload.chatId,
    characterCount: payload.characterIds.length,
  });

  // 1. Get the chat
  const chat = await repos.chats.findById(payload.chatId);
  if (!chat) {
    throw new Error(`Chat not found: ${payload.chatId}`);
  }
  // What the Lantern's announcement needs, read now: in the job child a read
  // of `chats` after this job's own buffered writes (the
  // backdrop binding) sees the pre-job snapshot and trips the read-your-writes
  // warning (#693).
  const lanternAlertEnabled = await readLanternImageAlert(chat);

  // The picture has to go into a store: a painter is not paid for one with no
  // place to hang it.
  try {
    await guardBackdropStore(payload.projectId ?? null, 'story background');
  } catch (error) {
    if (!isStoreShut(error)) throw error;
    logger.debug('[StoryBackground] The store for the picture takes no write now; nothing painted', {
      context: 'background-jobs.story-background', jobId: job.id, chatId: payload.chatId, projectId: payload.projectId ?? null,
    });
    await postLanternPictureNotKept({ chatId: payload.chatId, picture: BACKDROP, refusal: error });
    return;
  }

  // 2. Get the image profile
  const imageProfile = await repos.imageProfiles.findById(payload.imageProfileId);
  if (!imageProfile) {
    throw new Error(`Image profile not found: ${payload.imageProfileId}`);
  }

  // 3. Validate profile has an API key (or needs none)
  // The key the profile sends: its stored key, or '' when its provider needs none.
  const imageKey = await resolveProfileApiKey(repos, imageProfile);
  if (!imageKey.ok && imageKey.reason === 'no-key') {
    logger.warn('[StoryBackground] Image profile has no API key, skipping generation', {
      context: 'background-jobs.story-background',
      jobId: job.id,
      profileId: imageProfile.id,
    });
    return;
  }
  if (!imageKey.ok) {
    logger.warn('[StoryBackground] API key not found or invalid, skipping generation', {
      context: 'background-jobs.story-background',
      jobId: job.id,
      profileId: imageProfile.id,
      reason: describeKeyFailure(imageKey),
    });
    return;
  }
  const imageApiKey = imageKey.apiKey;

  // 4–10. The scene, its cast and the Concierge's decisions, crafted into a
  // prompt (`prepareScenePicture`, shared with the Generate Image dialog's
  // "Use the scene"). A story background passes no brief.
  const prepared = await prepareScenePicture({
    chat,
    imageProfile,
    imageApiKey,
    characterIds: payload.characterIds,
    sceneContext: payload.sceneContext,
    forceUncensored: payload.forceUncensored,
    excludeImageProfileIds: payload.excludeImageProfileIds,
    logContext: { context: 'background-jobs.story-background', jobId: job.id },
  });
  if (!prepared.ok) {
    logger.info('[StoryBackground] No background prompt; nothing painted', {
      context: 'background-jobs.story-background',
      jobId: job.id,
      chatId: payload.chatId,
      reason: prepared.reason,
      error: prepared.error,
    });
    return;
  }
  const {
    primaryImageProfile,
    primaryImageKey,
    conciergePolicy,
    forcedUnderstudy,
    isDangerousChat,
    hasUncensoredImageProvider,
    firstPrompt,
  } = prepared.plan;

  // 10. Generate the image — through the Concierge's failover chokepoint.
  //
  // A refusal is retried once on an uncensored understudy while the Concierge
  // is on duty, in any chat that is not Locked (the chokepoint asks
  // `failoverAllowed` against the current state).
  //
  // A prompt crafted for a moderated painter — concealment guidance, cleaned
  // appearances — is not what the understudy should paint: it takes the scene
  // as written. So when the concealed prompt is refused and the chokepoint
  // asks the understudy, the plan crafts it again, candidly, from the
  // appearances as written (`promptFor`). An already-candid prompt (an
  // Unmoderated chat, an uncensored profile, "Try uncensored") is resent as it
  // is. The refusal changes this one picture's prompt and nothing else: the
  // chat's state is the ledger's and `applyConciergeFlip`'s business.
  //
  // Backgrounds default to landscape; the shared builder maps that onto each
  // profile's own size / aspect ratio / prompt wording and attaches its LoRAs
  // and residual options. Natural style works better for ambient backgrounds,
  // so it is fixed.

  // The prompt the answering attempt was sent — what the file and the
  // Lantern's bubble record.
  let sentPrompt = firstPrompt;
  const attemptBackground: ImageAttempt = async (profile, key) => {
    const prompt = await prepared.plan.promptFor(profile);
    sentPrompt = prompt;
    return makeLoggedImageAttempt({
      userId: SINGLE_USER_ID,
      logType: 'IMAGE_GENERATION',
      prompt,
      primaryProfileId: imageProfile.id,
      chatId: payload.chatId,
      params: {
        overrides: { n: 1, style: 'natural' },
        orientation: 'landscape',
        logContext: { context: 'background-jobs.story-background', jobId: job.id, chatId: payload.chatId },
      },
    })(profile, key);
  };

  // A "Try uncensored" job keeps every painter the forced one was chosen
  // around (the chat's own profile and the refusal trail's) off the
  // failover's understudy too, so a painter that already refused the scene
  // is not paid to refuse it again (#680). An ordinary job excludes only its
  // primary, as the chokepoint always does.
  const excludeProfileIds = payload.forceUncensored
    ? [...new Set([imageProfile.id, ...(payload.excludeImageProfileIds ?? [])])]
    : [];
  logger.debug('[StoryBackground] Understudy exclusions', {
    context: 'background-jobs.story-background',
    jobId: job.id,
    forceUncensored: !!payload.forceUncensored,
    excludeProfileIds,
  });

  let failover;
  try {
    failover = await generateImageWithConciergeFailover(
      { profile: primaryImageProfile, apiKey: primaryImageKey },
      attemptBackground,
      {
        userId: SINGLE_USER_ID,
        chatId: payload.chatId,
        purpose: 'lantern',
        conciergePolicy,
        chat,
        primaryVia: forcedUnderstudy ? 'concierge' : 'primary',
        // The Lantern reports a refusal nobody got past in its own bubble.
        announceUnresolvedRefusal: false,
        excludeProfileIds,
      },
    );
  } catch (error) {
    const errorMessage = getErrorMessage(error);
    const trail = getConciergeTrail(error);
    const refused = trail?.find((a) => a.outcome === 'refused');
    if (refused && !trail!.some((a) => a.outcome === 'answered')) {
      // A refusal is an outcome, not a failure: the operator is told (with a
      // retry to hand) and the job completes, leaving the backdrop as it was.
      logger.info('[StoryBackground] Painter refused the scene; posting the Lantern\'s refusal', {
        context: 'background-jobs.story-background',
        jobId: job.id,
        chatId: payload.chatId,
        refusingProvider: refused.provider,
        refusingModel: refused.modelName,
        conciergeTrail: trail!.map(a => ({ profileName: a.profileName, outcome: a.outcome })),
      });
      await postLanternRefusalNotification({
        chatId: payload.chatId,
        refusal: { kind: 'background-refused', provider: refused.provider, modelName: refused.modelName },
        routeTrail: trail,
        chatLoaded: true,
      });
      return;
    }
    logger.error('[StoryBackground] Image generation failed', {
      context: 'background-jobs.story-background',
      jobId: job.id,
      error: errorMessage,
      isDangerousChat,
      hasUncensoredImageProvider,
      conciergeSource: conciergePolicy.source,
      conciergeTrail: trail?.map(a => ({ profileName: a.profileName, outcome: a.outcome })),
    }, error as Error);
    throw new Error(
      trail && trail.length > 1
        ? `Image generation failed after Concierge reroute: ${errorMessage}`
        : `Image generation failed: ${errorMessage}`,
    );
  }

  const generationResponse = failover.result;
  // The profile that actually produced the image — the understudy after a
  // reroute. Drives the file's `generationModel`.
  const activeImageProfile = failover.profile;
  if (failover.rerouted) {
    logger.info('[StoryBackground] Concierge uncensored reroute succeeded', {
      context: 'background-jobs.story-background',
      jobId: job.id,
      originalProfileId: imageProfile.id,
      fallbackProfileId: activeImageProfile.id,
      fallbackProvider: activeImageProfile.provider,
      fallbackModel: activeImageProfile.modelName,
    });
  }

  // 11. Save the generated image
  const decoded = await decodeProviderImage(generationResponse, 'story_background');
  if (!decoded) {
    logger.warn('[StoryBackground] No image data returned from provider', {
      context: 'background-jobs.story-background',
      jobId: job.id,
      imageCount: generationResponse.images?.length ?? 0,
    });
    return;
  }
  const { buffer, mimeType, filename: originalFilename } = decoded;
  // The link the store write creates: what the chat (and a 'latest_chat'
  // project) binds and the notice carries (refactor 4.17, Phase 3). The
  // bridges run over host-RPC in the job child, so it is real.
  let linkId: string;

  // Build linkedTo array with chat and character IDs
  const linkedTo = [payload.chatId, ...payload.characterIds];

  try {
    const folderProjectId = payload.projectId ?? null;

    // Project-scoped backgrounds keep landing in the project's official mount
    // (handled by fileStorageManager → project-store-bridge). Project-less
    // backgrounds must land in the global Lantern Backgrounds mount; no disk
    // fallback — fail rather than leak generated bytes into _general/.
    // The link and its meta are the picture's only record: no `files` row
    // (refactor 4.17 Phase 8 part 2). No label either: the meta records the
    // prompt, the account of record (bug 132).
    let stored: StoredImageBytes;
    const picture: GeneratedPicture = {
      width: decoded.width,
      height: decoded.height,
      linkedTo,
      generation: {
        prompt: sentPrompt,
        model: activeImageProfile.modelName,
        revisedPrompt: decoded.revisedPrompt,
      },
      generationModeration: failover.moderation,
    };
    // The link's meta and subjects cross with the bytes in the host-RPC write
    // and land beside the link in the parent (refactor 4.17 Phase 7).
    const linkMeta = linkMetaForGenerated(picture);

    if (folderProjectId) {
      const uploadResult = await fileStorageManager.uploadFile({
        filename: originalFilename,
        content: buffer,
        contentType: mimeType,
        projectId: folderProjectId,
        folderPath: '/story-backgrounds/',
        ...linkMeta,
      });
      stored = uploadResult;
    } else {
      const written = await writeLanternBackgroundToMountStore({
        filename: originalFilename,
        content: buffer,
        contentType: mimeType,
        subfolder: 'generated',
        ...linkMeta,
      });
      stored = written;
    }

    if (!stored.linkId) {
      throw new Error('The storage bridge reported no link for the stored background');
    }
    linkId = stored.linkId;

    logger.info('[StoryBackground] Image saved successfully', {
      context: 'background-jobs.story-background',
      jobId: job.id,
      linkId,
    });
  } catch (error) {
    if (isStoreShut(error)) {
      logger.info('[StoryBackground] The store was switched off, or a conversion of it began, while the picture was painted; it is not kept', {
        context: 'background-jobs.story-background', jobId: job.id, chatId: payload.chatId,
      });
      await postLanternPictureNotKept({ chatId: payload.chatId, picture: BACKDROP, refusal: error });
      return;
    }
    logger.error('[StoryBackground] Failed to save image', {
      context: 'background-jobs.story-background',
      jobId: job.id,
    }, error as Error);
    throw new Error(`Failed to save generated image: ${getErrorMessage(error)}`);
  }

  // 12. Update chat with the new background image ID
  await repos.chats.update(payload.chatId, {
    storyBackgroundImageId: linkId,
    lastBackgroundGeneratedAt: new Date().toISOString(),
  });

  // 13. If chat belongs to a project with 'latest_chat' display mode, update project reference
  if (payload.projectId) {
    const { projectId } = payload;
    const project = await readOr(null, () => repos.projects.findById(projectId), 'the picture stands in its chat, and the project keeps the background it had');
    if (project && project.backgroundDisplayMode === 'latest_chat') {
      await repos.projects.update(payload.projectId, {
        storyBackgroundImageId: linkId,
      });

    }
  }

  logger.info('[StoryBackground] Story background generation completed', {
    context: 'background-jobs.story-background',
    jobId: job.id,
    chatId: payload.chatId,
    linkId,
  });

  await postLanternImageNotification({
    chatId: payload.chatId,
    linkId,
    kind: { kind: 'background' },
    prompt: sentPrompt,
    // A "Try uncensored" backdrop answered first time still says who sent it.
    routeTrail: forcedUnderstudy && failover.trail.length === 0
      ? composeRetryRouteTrail(null, activeImageProfile, 'image')
      : failover.trail,
    alertEnabled: lanternAlertEnabled,
  });
}
