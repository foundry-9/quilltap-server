/**
 * Character Avatar Generation Handler
 *
 * Generates a portrait avatar for a character based on their equipped wardrobe
 * items and physical descriptions. Triggered when outfits change in a chat
 * with avatar generation enabled.
 *
 * Follows the story-background handler pattern but generates portrait-oriented
 * character avatars instead of landscape backgrounds.
 */

import { BackgroundJob } from '@/lib/schemas/types';
import { getRepositories } from '@/lib/repositories/factory';
import { describeKeyFailure, resolveProfileApiKey } from '@/lib/profiles/resolve-api-key';
import {
  getCharacterVaultStore,
  guardCharacterVault,
  writeCharacterAvatarToVault,
} from '@/lib/file-storage/character-vault-bridge';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import type { CharacterAvatarGenerationPayload } from '../queue-service';
import {
  resolveConciergeSettings,
} from '@/lib/concierge/resolver';
import {
  classifyContent as classifyDangerousContent,
} from '@/lib/services/dangerous-content/gatekeeper.service';
import { resolveImageProviderForDangerousContent } from '@/lib/services/dangerous-content/provider-routing.service';
import {
  generateImageWithConciergeFailover,
  getConciergeTrail,
} from '@/lib/services/dangerous-content/image-failover';
import { isUncensoredImageProfile } from '@/lib/services/dangerous-content/understudy';
import type { CheapLLMSelection } from '@/lib/llm/cheap-llm';
import { resolveCheapLLMSelectionForUser } from '@/lib/llm/cheap-llm-user-selection';
import { buildCharacterAvatarPrompt } from '@/lib/image-gen/avatar-prompt';
import { loadCarryingPhrase } from '@/lib/inventory/image-description';
import { resolveProjectMountPointIds } from '@/lib/mount-index/tiered-mount-pool';
import { resolveAesthetic, getProjectOfficialMountPointId } from '@/lib/image-gen/aesthetic';
import { buildImageGenParams } from '@/lib/image-gen/params-builder';
import { decodeProviderImage, makeLoggedImageAttempt } from '@/lib/image-gen/image-attempt';
import { linkMetaForGenerated, type GeneratedPicture } from '@/lib/files/generated-file-row';
import { postLanternImageNotification, postLanternPictureNotKept, readLanternImageAlert } from '@/lib/services/lantern-notifications/writer';
import { deriveAvatarCacheKey, lookupCachedAvatar } from '@/lib/image-gen/avatar-cache';
import { loadOutwardCast, ROOM_VIEWER } from '@/lib/characters/outward';
import { figureInCast, seatIdForCharacter } from '@/lib/image-gen/depicted-figure';
import { MODEL_ROUTE_PREFERENCES, getInstanceSettings } from '@/lib/instance-settings';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { isStoreShut } from '@/lib/mount-index/file-op-error';

/**
 * Point a chat (and the character's per-chat override) at an avatar image.
 *
 * Shared by the generation path and the configuration-cache hit path: a reused
 * avatar must bind exactly the way a freshly drawn one does, or the two paths
 * drift and a cached avatar shows up in one surface but not the other.
 */
async function bindAvatarToChat(
  repos: ReturnType<typeof getRepositories>,
  args: {
    chat: { characterAvatars?: unknown; messageCount?: number | null };
    character: { id: string; avatarOverrides?: Array<{ chatId: string; imageId: string }> | null };
    chatId: string;
    /**
     * The picture's link id — the bridge's `written.linkId`, or a cached
     * roll's own link — which every binding below records (refactor 4.17,
     * Phase 3). Never the `files` row's id.
     */
    linkId: string;
    /** Timeline source: a freshly drawn avatar, or a reused one for the same configuration. */
    source: 'generated' | 'cache';
  },
): Promise<void> {
  const { chat, character, chatId, linkId, source } = args;

  // The Salon avatar timeline: from this moment the chat's bubbles for this
  // character carry the new look; earlier bubbles keep theirs. Recorded
  // before the bindings below so the parent's replay reads the prior
  // override for the first-time baseline (it is also passed explicitly).
  const priorImageId = (character.avatarOverrides || []).find(o => o.chatId === chatId)?.imageId ?? null;
  await repos.avatarTimeline.record({
    chatId,
    characterId: character.id,
    imageId: linkId,
    source,
    priorImageId,
  });

  // One key, merged against the live row when the parent applies it: two
  // avatar jobs for this chat (a held refresh releases several at once) each
  // read the same snapshot, and a whole-map write from each dropped the
  // other's binding.
  await repos.chats.setCharacterAvatar(chatId, character.id, {
    imageId: linkId,
    generatedAt: new Date().toISOString(),
    afterMessageCount: chat.messageCount ?? 0,
  });
  logger.debug('[CharacterAvatar] Chat avatar binding buffered', {
    context: 'background-jobs.character-avatar',
    chatId,
    characterId: character.id,
    linkId,
    source,
  });

  // Likewise one chat's entry, merged against the live row: `character` was
  // read before the image call, so writing its whole list back would undo any
  // face another chat was given meanwhile (#900).
  await repos.characters.setChatAvatarOverride(character.id, chatId, linkId);
}

/**
 * Handle CHARACTER_AVATAR_GENERATION job.
 *
 * 1. Load character + equipped wardrobe items
 * 2. Build appearance description from physical descriptions + equipped items
 * 3. Look the configuration up in the avatar cache — a hit binds and stops here
 * 4. Run prompt through Concierge (dangerous content classification + provider rerouting)
 * 5. Generate portrait image
 * 6. Store image in the character's vault and update chat.characterAvatars
 */
export async function handleCharacterAvatarGeneration(job: BackgroundJob): Promise<void> {
  const payload = job.payload as unknown as CharacterAvatarGenerationPayload;
  const repos = getRepositories();

  logger.info('[CharacterAvatar] Starting avatar generation', {
    context: 'background-jobs.character-avatar',
    jobId: job.id,
    chatId: payload.chatId,
    characterId: payload.characterId,
  });

  // 1. Load chat
  const chat = await repos.chats.findById(payload.chatId);
  if (!chat) {
    throw new Error(`Chat not found: ${payload.chatId}`);
  }

  // A refresh held for the next turn was asked for under the chat's
  // auto-avatar setting; if it was switched off while the job waited, honour that.
  if (payload.awaitingTurn && (!chat.avatarGenerationEnabled || chat.chatType === 'autonomous')) {
    logger.info('[CharacterAvatar] Held refresh skipped: the chat no longer auto-updates avatars', {
      context: 'background-jobs.character-avatar',
      jobId: job.id,
      chatId: payload.chatId,
      characterId: payload.characterId,
    });
    return;
  }

  // What Aurora's announcement needs, read before this job writes the chat:
  // in the job child a `chats` read after its own buffered writes (the avatar
  // binding) sees the pre-job snapshot and trips the
  // read-your-writes warning (#693).
  const lanternAlertEnabled = await readLanternImageAlert(chat);

  // 2. Load character
  const character = await repos.characters.findById(payload.characterId);
  if (!character) {
    throw new Error(`Character not found: ${payload.characterId}`);
  }

  // 3. Get image profile
  const imageProfile = await repos.imageProfiles.findById(payload.imageProfileId);
  if (!imageProfile) {
    throw new Error(`Image profile not found: ${payload.imageProfileId}`);
  }

  // The key the profile sends: its stored key, or '' when its provider needs none.
  const imageKey = await resolveProfileApiKey(repos, imageProfile);
  if (!imageKey.ok && imageKey.reason === 'no-key') {
    logger.warn('[CharacterAvatar] Image profile has no API key, skipping', {
      context: 'background-jobs.character-avatar',
      jobId: job.id,
      profileId: imageProfile.id,
    });
    return;
  }
  if (!imageKey.ok) {
    logger.warn('[CharacterAvatar] API key not found or invalid, skipping', {
      context: 'background-jobs.character-avatar',
      jobId: job.id,
      profileId: imageProfile.id,
      reason: describeKeyFailure(imageKey),
    });
    return;
  }
  const imageApiKey = imageKey.apiKey;

  // 4. Build portrait prompt — 3/4 head-and-shoulders crop, no scenario context.
  // Scenario text is deliberately excluded: it often mentions other characters
  // or narrative elements that cause image models to depict multiple people.
  // The fitting-room override (when present) takes priority over the chat's
  // stored equipped state — the operator may be previewing an outfit that
  // hasn't been committed to the chat.
  const equippedSlots = payload.equippedSlotsOverride
    ?? await repos.chats.getEquippedOutfitForCharacter(payload.chatId, payload.characterId);
  const avatarProjectTier = await resolveProjectMountPointIds(chat.projectId);
  // Aurora character aesthetic (people/outfit look), project-over-global. The
  // Ariel Clause (depiction-guidelines.md) deliberately does NOT apply to avatars.
  const characterAesthetic = await resolveAesthetic({
    kind: 'aurora',
    projectOfficialMountPointId: await getProjectOfficialMountPointId(chat.projectId),
  });
  // What the character carries in this chat (the Inventory's image phrase),
  // beside the outfit — only the objects flagged to show in an avatar. Null
  // when nothing carried is depicted.
  const carrying = await loadCarryingPhrase(repos, chat, payload.characterId, { avatarOnly: true });
  // The face is what the room sees of the character's seat (the outward
  // door); the outfit and what they carry stay the real character's. The
  // seat is found by the character it holds — a present one first.
  const roomCast = await loadOutwardCast(chat, ROOM_VIEWER, { characters: [character], charactersOnly: true });
  const figure = figureInCast(roomCast, chat.participants, character);
  // A picture drawn while the seat wears a disguise is linked to the
  // disguise, which keeps it out of the wearer's own avatar rolls.
  const wornDisguiseId = (() => {
    const seatId = seatIdForCharacter(chat.participants, character.id);
    return seatId ? roomCast.ledger.currentWearing(seatId)?.snapshot.disguiseId ?? null : null;
  })();
  logger.debug('[CharacterAvatar] Drawing the room view of the seat', {
    context: 'background-jobs.character-avatar',
    jobId: job.id,
    chatId: payload.chatId,
    characterId: payload.characterId,
    outwardName: figure.outward.name,
  });
  const { prompt, hasAppearance, leafCounts } = await buildCharacterAvatarPrompt(repos, figure, {
    equippedSlots,
    projectTier: avatarProjectTier,
    characterAesthetic,
    carrying,
  });

  if (!hasAppearance) {
    logger.warn('[CharacterAvatar] No appearance data available, skipping', {
      context: 'background-jobs.character-avatar',
      jobId: job.id,
      characterId: payload.characterId,
    });
    return;
  }

  // 5. Avatar configuration cache.
  //
  // Keyed on the prompt alone — the profile and model that would paint it are
  // not part of a configuration, so a portrait this character already has in
  // this outfit is reused whichever profile the chat uses. Looked up before the
  // Concierge classification below, so a hit skips that LLM call as well as the
  // image call, the WebP transcode and the file write.
  const cacheKey = deriveAvatarCacheKey(prompt);

  // The chat's Concierge policy, resolved before the cache: the key is the
  // prompt alone, so a portrait the uncensored desk drew for one chat would
  // otherwise turn up in a chat that may not use the desk.
  // The background model is required too: it may read the prompt first (step 6).
  const chatSettings = await getInstanceSettings({ require: MODEL_ROUTE_PREFERENCES });
  const conciergePolicy = resolveConciergeSettings(chatSettings, chat);
  // A chat may show an uncensored portrait when the Concierge may send its
  // calls to the desk (Unmoderated, or a Moderated chat with failover), or
  // when its own profile is itself uncensored.
  const allowUncensoredCached = conciergePolicy.failoverAllowed
    || isUncensoredImageProfile(imageProfile, conciergePolicy);
  logger.debug('[CharacterAvatar] Concierge policy resolved', {
    context: 'background-jobs.character-avatar',
    jobId: job.id,
    conciergeSource: conciergePolicy.source,
    preScreen: conciergePolicy.preScreen.enabled,
    scanImagePrompts: conciergePolicy.preScreen.scanImagePrompts,
    allowUncensoredCached,
  });

  if (!payload.force) {
    const cached = await lookupCachedAvatar(repos, cacheKey, payload.characterId, {
      allowUncensored: allowUncensoredCached,
    });
    // A hit is the roll's own live link, which the cache read from the
    // link meta; a roll no link holds is never a hit, and is drawn again: a
    // reference binds a link id and nothing else.
    if (cached) {
      await bindAvatarToChat(repos, {
        chat,
        character,
        chatId: payload.chatId,
        linkId: cached.linkId,
        source: 'cache',
      });

      // No Lantern notification: nothing was produced. The avatar still reaches
      // the Salon through the normal realtime path.
      logger.info('[CharacterAvatar] Reused cached avatar for this configuration', {
        context: 'background-jobs.character-avatar',
        jobId: job.id,
        chatId: payload.chatId,
        characterId: payload.characterId,
        linkId: cached.linkId,
        leafCounts,
      });
      return;
    }
  }

  // A new portrait goes into the vault: a painter is not paid for one it cannot keep.
  try {
    await guardCharacterVault(payload.characterId, 'character avatar');
  } catch (error) {
    if (!isStoreShut(error)) throw error;
    logger.debug('[CharacterAvatar] The vault takes no write now; nothing drawn', {
      context: 'background-jobs.character-avatar', jobId: job.id, chatId: payload.chatId, characterId: payload.characterId,
    });
    await postLanternPictureNotKept({ chatId: payload.chatId, picture: `the portrait of ${character.name}`, refusal: error });
    return;
  }

  // Params for the requested profile, used verbatim for generation; only a
  // reroute rebuilds them, since the fallback provider's shape mechanism, LoRA
  // support and stored options are all its own.
  const { params: avatarParams } = buildImageGenParams({
    profile: imageProfile,
    prompt,
    overrides: { n: 1, style: 'natural' },
    orientation: 'portrait',
    logContext: { context: 'background-jobs.character-avatar', jobId: job.id },
  });

  // 6. Concierge check — classify the prompt for dangerous content when the
  // chat's pre-screen is on (off duty, Locked and Unmoderated chats skip it).
  // The policy itself was resolved before the cache lookup.

  let effectiveImageProfile = imageProfile;
  let effectiveApiKey: string = imageApiKey;

  if (conciergePolicy.routeDirect) {
    // An Unmoderated chat goes straight to the uncensored desk: the verdict is
    // already in, so there is no pre-screen to wait on.
    const routeResult = await resolveImageProviderForDangerousContent(
      imageProfile,
      imageApiKey,
      conciergePolicy,
      SINGLE_USER_ID
    );
    if (routeResult.rerouted) {
      effectiveImageProfile = routeResult.imageProfile;
      effectiveApiKey = routeResult.apiKey;
    }
    logger.info('[CharacterAvatar] Unmoderated chat: routed direct to the uncensored desk', {
      context: 'background-jobs.character-avatar',
      jobId: job.id,
      rerouted: routeResult.rerouted,
      profile: effectiveImageProfile.name,
    });
  } else if (conciergePolicy.preScreen.enabled && conciergePolicy.preScreen.scanImagePrompts) {
    let cheapLLMSelection: CheapLLMSelection | null = null;
    try {
      const resolved = await resolveCheapLLMSelectionForUser(repos, chatSettings);
      cheapLLMSelection = resolved?.selection ?? null;
    } catch (error) {
      logger.warn('[CharacterAvatar] Failed to build cheap LLM selection for danger classification', {
        context: 'background-jobs.character-avatar',
        jobId: job.id,
        error: getErrorMessage(error),
      });
    }

    if (cheapLLMSelection) {
      try {
        const classification = await classifyDangerousContent(
          prompt,
          cheapLLMSelection,
          SINGLE_USER_ID,
          conciergePolicy,
          payload.chatId
        );

        if (classification.verdict === 'unknown') {
          logger.warn('[CharacterAvatar] The avatar prompt could not be classified; it goes on as unflagged', {
            context: 'background-jobs.character-avatar',
            jobId: job.id,
            why: classification.why,
          });
        } else if (classification.verdict === 'flagged') {
          logger.info('[CharacterAvatar] Avatar prompt classified as dangerous', {
            context: 'background-jobs.character-avatar',
            jobId: job.id,
            score: classification.score,
            categories: classification.categories.map(c => c.category),
            conciergeSource: conciergePolicy.source,
          });

          if (conciergePolicy.failoverAllowed) {
            const routeResult = await resolveImageProviderForDangerousContent(
              imageProfile,
              imageApiKey,
              conciergePolicy,
              SINGLE_USER_ID
            );

            if (routeResult.rerouted) {
              effectiveImageProfile = routeResult.imageProfile;
              effectiveApiKey = routeResult.apiKey;
              logger.info('[CharacterAvatar] Rerouted to uncensored image provider', {
                context: 'background-jobs.character-avatar',
                jobId: job.id,
                originalProfile: imageProfile.name,
                uncensoredProfile: routeResult.imageProfile.name,
                reason: routeResult.reason,
              });
            } else {
              logger.warn('[CharacterAvatar] No uncensored image provider available, using original', {
                context: 'background-jobs.character-avatar',
                jobId: job.id,
                reason: routeResult.reason,
              });
            }
          }
        }
      } catch (error) {
        // Fail safe — never block avatar generation on classification errors
        logger.error('[CharacterAvatar] Prompt classification failed, continuing normally', {
          context: 'background-jobs.character-avatar',
          jobId: job.id,
          error: getErrorMessage(error),
        });
      }
    }
  }

  // 7. Generate portrait image — through the Concierge's failover chokepoint,
  // which retries a content refusal once on an uncensored understudy.
  //
  // Avatars default to portrait; the shared builder maps that onto each
  // provider's own size / aspect ratio / prompt wording and attaches the
  // profile's LoRAs and residual options — the same params the Salon's
  // `generate_image` gets. The params the cache key was derived from are
  // reused for the requested profile; any other profile (a pre-generation
  // Concierge reroute, or the post-hoc understudy) has a shape mechanism, LoRA
  // support and stored options of its own, so that case rebuilds.
  const attemptPortrait = makeLoggedImageAttempt({
    userId: SINGLE_USER_ID,
    logType: 'IMAGE_GENERATION',
    prompt,
    primaryProfileId: effectiveImageProfile.id,
    chatId: payload.chatId,
    characterId: payload.characterId,
    params: {
      overrides: { n: 1, style: 'natural' },
      orientation: 'portrait',
      logContext: { context: 'background-jobs.character-avatar', jobId: job.id },
    },
    prebuilt: { profileId: imageProfile.id, params: avatarParams },
  });

  let failover;
  try {
    failover = await generateImageWithConciergeFailover(
      { profile: effectiveImageProfile, apiKey: effectiveApiKey },
      attemptPortrait,
      {
        userId: SINGLE_USER_ID,
        chatId: payload.chatId,
        purpose: 'avatar',
        conciergePolicy,
        chat,
        primaryVia: effectiveImageProfile.id !== imageProfile.id ? 'concierge' : 'primary',
      },
    );
  } catch (error) {
    const errorMessage = getErrorMessage(error);
    const trail = getConciergeTrail(error);
    const refused = trail?.find((a) => a.outcome === 'refused');
    if (refused && !trail!.some((a) => a.outcome === 'answered')) {
      // A refusal is an outcome, not a failure. The chokepoint has already
      // announced it (the Concierge's bubble) and put it on the chat's refusal
      // ledger; in the job child those writes are buffered and land only when
      // the job completes, and a retry would pay the refusing painter again.
      // So the job completes and the portrait stays as it was.
      logger.info('[CharacterAvatar] Painter refused the portrait; completing without a new avatar', {
        context: 'background-jobs.character-avatar',
        jobId: job.id,
        chatId: payload.chatId,
        characterId: payload.characterId,
        refusingProvider: refused.provider,
        refusingModel: refused.modelName,
        conciergeTrail: trail!.map(a => ({ profileName: a.profileName, outcome: a.outcome })),
      });
      return;
    }
    logger.error('[CharacterAvatar] Image generation failed', {
      context: 'background-jobs.character-avatar',
      jobId: job.id,
      error: errorMessage,
      conciergeTrail: trail?.map(a => ({ profileName: a.profileName, outcome: a.outcome })),
    }, error as Error);
    throw new Error(
      trail && trail.length > 1
        ? `Avatar image generation failed after Concierge reroute: ${errorMessage}`
        : `Avatar image generation failed: ${errorMessage}`,
    );
  }

  const generationResponse = failover.result;
  // Downstream file metadata records the provider that actually produced the image.
  effectiveImageProfile = failover.profile;
  if (failover.rerouted) {
    logger.info('[CharacterAvatar] Concierge uncensored reroute succeeded', {
      context: 'background-jobs.character-avatar',
      jobId: job.id,
      fallbackProfileId: failover.profile.id,
      fallbackProvider: failover.profile.provider,
      fallbackModel: failover.profile.modelName,
    });
  }

  // 8. Save generated image
  const decoded = await decodeProviderImage(
    generationResponse,
    `avatar_${character.name.replace(/[^a-zA-Z0-9]/g, '_')}`,
  );
  if (!decoded) {
    logger.warn('[CharacterAvatar] No image data returned from provider', {
      context: 'background-jobs.character-avatar',
      jobId: job.id,
      imageCount: generationResponse.images?.length ?? 0,
    });
    return;
  }

  // The link the vault write creates: what the chat binds and the notice
  // carries. Set by the bridge (over host-RPC in the job child, so it is real).
  let linkId: string;

  try {
    // Every avatar goes to the character's vault, project context or not.
    //
    // Reading a mount blob is addressed by blob id with no project scoping and
    // no permission check (an instance has one user), so a chat in any project
    // can render a fileId whose bytes live in the vault. That is what lets the
    // configuration cache be shared across projects without hard-linking
    // anything: link groups exist to give write-through on mutable documents,
    // and avatar bytes are never edited in place.
    //
    // The vault is provisioned at character creation and re-asserted by startup
    // backfill; if it is somehow missing we refuse to write rather than leak
    // bytes into the catch-all _general/. The handler runs in the forked job
    // child whose DB connection is readonly and whose writes are buffered (no
    // read-your-writes), so we cannot ensureCharacterVault() inline here — the
    // parent's character-create flow (or the startup backfill) owns that.
    const vault = await getCharacterVaultStore(payload.characterId);
    if (!vault) {
      throw new Error(
        `Character ${payload.characterId} has no linked database-backed vault; cannot persist wardrobe avatar.`,
      );
    }
    const picture: GeneratedPicture = {
      width: decoded.width,
      height: decoded.height,
      linkedTo: wornDisguiseId ? [payload.chatId, payload.characterId, wornDisguiseId] : [payload.chatId, payload.characterId],
      tags: [payload.characterId],
      generation: {
        prompt,
        // The profile that actually produced the image — the understudy after a reroute.
        model: effectiveImageProfile.modelName,
        revisedPrompt: decoded.revisedPrompt,
      },
      // Bind this configuration's cache key to the new image — the newest
      // holder wins, which is exactly what makes a forced reroll the new
      // canonical portrait for this character in this outfit.
      generationKey: cacheKey,
      // Moderated, uncensored by choice, sent to the desk, or the understudy's.
      generationModeration: failover.moderation,
    };
    // The link's meta and subjects cross with the bytes in the host-RPC write
    // and land beside the link in the parent (refactor 4.17 Phase 7).
    const written = await writeCharacterAvatarToVault({
      characterId: payload.characterId,
      kind: 'history',
      filename: decoded.filename,
      content: decoded.buffer,
      contentType: decoded.mimeType,
      ...linkMetaForGenerated(picture),
    });

    // The link and its meta are the picture's only record: no `files` row
    // (refactor 4.17 Phase 8 part 2).
    linkId = written.linkId;

    logger.info('[CharacterAvatar] Avatar image saved', {
      context: 'background-jobs.character-avatar',
      jobId: job.id,
      linkId,
    });
  } catch (error) {
    if (isStoreShut(error)) {
      logger.info('[CharacterAvatar] The vault was switched off, or a conversion of it began, while the portrait was drawn; it is not kept', {
        context: 'background-jobs.character-avatar', jobId: job.id, chatId: payload.chatId, characterId: payload.characterId,
      });
      await postLanternPictureNotKept({ chatId: payload.chatId, picture: `the portrait of ${character.name}`, refusal: error });
      return;
    }
    logger.error('[CharacterAvatar] Failed to save avatar image', {
      context: 'background-jobs.character-avatar',
      jobId: job.id,
    }, error as Error);
    throw new Error(`Failed to save avatar image: ${getErrorMessage(error)}`);
  }

  // 9. Bind the chat (and the character's per-chat override) to the new avatar
  await bindAvatarToChat(repos, {
    chat,
    character,
    chatId: payload.chatId,
    linkId,
    source: 'generated',
  });

  logger.info('[CharacterAvatar] Avatar generation completed', {
    context: 'background-jobs.character-avatar',
    jobId: job.id,
    chatId: payload.chatId,
    characterId: payload.characterId,
    linkId,
  });

  // The portrait notice names the sitter as the picture shows them: the
  // room's view of the seat (the outward door).
  await postLanternImageNotification({
    chatId: payload.chatId,
    linkId,
    kind: { kind: 'avatar', characterName: figure.outward.name },
    prompt,
    routeTrail: failover.trail,
    alertEnabled: lanternAlertEnabled,
  });
}
