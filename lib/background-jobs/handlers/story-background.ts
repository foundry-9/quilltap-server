/**
 * Story Background Generation Job Handler
 *
 * Handles STORY_BACKGROUND_GENERATION background jobs by generating
 * atmospheric landscape images based on chat context and characters.
 */

import { BackgroundJob } from '@/lib/schemas/types';
import { getRepositories } from '@/lib/repositories/factory';
import { resolveProfileApiKey } from '@/lib/profiles/resolve-api-key';
import { fileStorageManager } from '@/lib/file-storage/manager';
import {
  getLanternBackgroundsStore,
  writeLanternBackgroundToMountStore,
} from '@/lib/file-storage/lantern-store-bridge';

import { CONCEALMENT_MARKER, craftStoryBackgroundPrompt, deriveSceneContext, extractRoomConversation, throwIfLostToTimeout, type ChatMessage } from '@/lib/memory/cheap-llm-tasks';
import { parseStoredSceneState, isParticipantPresent, type SceneState } from '@/lib/schemas/chat.types';
import { type CheapLLMSelection, resolveUncensoredCheapLLMSelection, selectionFromProfile } from '@/lib/llm/cheap-llm';
import { resolveCheapLLMSelectionForUser } from '@/lib/llm/cheap-llm-user-selection';
import { logger } from '@/lib/logger';
import { loadSpeakerNames } from '@/lib/chat/speaker-names';
import { buildNameRoster, scanNames, type RosterPerson } from '@/lib/chat/name-roster';
import { getErrorMessage } from '@/lib/error-utils';
import type { StoryBackgroundGenerationPayload } from '../queue-service';
import {
  equippedWardrobeItemsForAppearance,
  resolveCharacterAppearances,
  sceneDescriptionParts,
  sanitizeAppearancesIfNeeded,
  type AppearanceResolutionInput,
  type AppearanceResolutionResult,
} from '@/lib/image-gen/appearance-resolution';
import {
  resolveAesthetic,
  resolveDepictionGuidelines,
  getProjectOfficialMountPointId,
} from '@/lib/image-gen/aesthetic';
import {
  resolveConciergeSettings,
} from '@/lib/concierge/resolver';
import {
  generateImageWithConciergeFailover,
  getConciergeTrail,
} from '@/lib/services/dangerous-content/image-failover';
import { shouldUseUncensoredRoute } from '@/lib/concierge/chat-override';
import { resolveImageProviderForDangerousContent } from '@/lib/services/dangerous-content/provider-routing.service';
import { decodeProviderImage, makeLoggedImageAttempt, type ImageAttempt } from '@/lib/image-gen/image-attempt';
import {
  createGeneratedFileRow,
  linkMetaForGenerated,
  type GeneratedPicture,
  type StoredImageBytes,
} from '@/lib/files/generated-file-row';
import {
  postLanternImageNotification,
  postLanternRefusalNotification,
} from '@/lib/services/lantern-notifications/writer';
import {
  composeRetryRouteTrail,
  resolveImageRetryUnderstudy,
} from '@/lib/services/dangerous-content/retry-uncensored';
import { isUncensoredImageProfile, resolveUncensoredTextUnderstudy, type ImageUnderstudy } from '@/lib/services/dangerous-content/understudy';
import { resolveProjectMountPointIds } from '@/lib/mount-index/tiered-mount-pool';
import { figureGenderPrefix } from '@/lib/characters/pronoun-gender';
import type { Character, ImageProfile } from '@/lib/schemas/types';
import { loadOutwardCast, outwardOf, ROOM_VIEWER, type OutwardCharacter } from '@/lib/characters/outward';
import { figureInCast, type DepictedFigure } from '@/lib/image-gen/depicted-figure';
import { isHumanoid, pickPhysicalDescription } from '@/lib/characters/physical-description';
import { loadImageAtlasView, resolveAtlasImageReferences, type KnownThing } from '@/lib/atlas/image-reference';
import { getInstanceSettings } from '@/lib/instance-settings';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildBasicEnumeration(char: OutwardCharacter): string {
  const primary = char.physicalDescription;
  return sceneDescriptionParts(
    {
      physicalDescription: pickPhysicalDescription(primary, 'scene') || char.name,
      clothingDescription: '',
      humanoid: isHumanoid(primary),
    },
    figureGenderPrefix(char),
  ).join('. ').trim();
}

/**
 * Scan a story-background image prompt for any user-workspace character names
 * that are mentioned but lack a matching `Name: ...` enumeration entry, and
 * append canonical enumerations for them. Image providers otherwise hallucinate
 * appearances for characters named in the scene description but not enumerated
 * — typically off-scene-state characters who never made the participant list.
 *
 * Always uses the compact `buildBasicEnumeration` form (gender prefix +
 * mediumPrompt/shortPrompt). The richer participant-resolved description
 * carries the equipped wardrobe with full prose, which dwarfs the image
 * prompt and confuses providers; a back-fill on a name the crafter dropped
 * doesn't earn the wardrobe injection.
 */
function appendMissingCharacterEnumerations(
  prompt: string,
  userCharacters: OutwardCharacter[],
  depicted: ReadonlyArray<Pick<OutwardCharacter, 'name' | 'aliases'>>,
): { prompt: string; added: Array<{ name: string }> } {
  const added: Array<{ name: string }> = [];
  // Whose name is in the prompt is the roster's question, asked once over
  // everyone who may be meant: the depicted figures as well as the absent, so
  // "Marie Red Cloud" in the scene is never also read as an absent "Marie".
  const people: Array<RosterPerson & { character: OutwardCharacter | null }> = [
    ...depicted.map((f, i) => ({ id: `depicted:${i}`, name: f.name, aliases: f.aliases, inRoom: true, character: null })),
    ...userCharacters.map((c, i) => ({ id: `absent:${i}`, name: c.name, character: c })),
  ];
  const roster = buildNameRoster(people, { caseInsensitive: true });

  let result = prompt;
  const seen = new Set<string>();
  // Read from the crafter's prompt only: an appended enumeration's own prose
  // must not summon a further character.
  for (const hit of scanNames(prompt, roster)) {
    const char = hit.term.owner?.character;
    const id = hit.term.owner?.id;
    if (!char || !id || seen.has(id)) continue;
    seen.add(id);
    if (!char.name || char.name.length < 2) continue;
    // Already enumerated as "Name:" somewhere in the prompt — leave it alone.
    const enumRe = new RegExp(`(?:^|[.!?]\\s+)${escapeRegex(char.name)}\\s*:\\s`, 'i');
    if (enumRe.test(result)) continue;

    const desc = buildBasicEnumeration(char);
    if (!desc) continue;
    const trailing = /[.!?]\s*$/.test(result) ? ' ' : '. ';
    result = `${result.trimEnd()}${trailing}${char.name}: ${desc.replace(/\s*\.?\s*$/, '')}.`;
    added.push({ name: char.name });
  }
  return { prompt: result, added };
}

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
    });
    return;
  }
  const imageApiKey = imageKey.apiKey;

  // 4. Load character data for descriptions
  const characters = await Promise.all(
    payload.characterIds.map(id => repos.characters.findById(id))
  );
  const validCharacters = characters.filter((c): c is Character => c !== null);

  // What the room sees of each depicted character: their seat's outward
  // character (name, pronouns, physical description). The real character
  // stays beside it for the mechanics — the equipped outfit, the Inventory,
  // the vault's depiction guidelines. Built from the characters in hand.
  const roomCast = await loadOutwardCast(chat, ROOM_VIEWER, { characters: validCharacters, charactersOnly: true });
  const figures: Array<DepictedFigure & { character: Character }> = validCharacters.map(character => ({
    character,
    ...figureInCast(roomCast, chat.participants, character),
  }));
  logger.debug('[StoryBackground] Depicting the room cast', {
    context: 'background-jobs.story-background',
    jobId: job.id,
    chatId: payload.chatId,
    figures: figures.map(f => ({ characterId: f.characterId, name: f.outward.name })),
  });

  // Check if we have a fresh scene state to use
  let sceneStateData: SceneState | null = null;
  const storedScene = parseStoredSceneState(chat.sceneState);
  if (storedScene) {
    // Consider scene state "fresh" if within 5 messages of current count
    const messageGap = (chat.messageCount ?? 0) - storedScene.updatedAtMessageCount;
    if (messageGap <= 5) {
      sceneStateData = storedScene;
      logger.info('[StoryBackground] Using fresh scene state for context', {
        context: 'background-jobs.story-background',
        jobId: job.id,
        chatId: payload.chatId,
        sceneStateAge: messageGap,
      });
    }
  }

  // 5. Get user's chat settings for cheap LLM configuration
  const chatSettings = await getInstanceSettings();

  // 6. Get cheap LLM selection for prompt crafting. The standard cheap LLM
  // makes the initial attempt at story backgrounds (the Concierge desk's
  // imagePromptProfileId is used as a retry fallback if the safe provider returns empty).
  const resolvedCheapLLM = await resolveCheapLLMSelectionForUser(repos, chatSettings);

  if (!resolvedCheapLLM) {
    logger.warn('[StoryBackground] No connection profiles available for prompt crafting', {
      context: 'background-jobs.story-background',
      jobId: job.id,
    });
    return;
  }

  const { allProfiles } = resolvedCheapLLM;
  let cheapLLMSelection: CheapLLMSelection | null = resolvedCheapLLM.selection;

  // Resolve the Concierge policy early (needed for uncensored routing and appearance sanitization)
  const conciergePolicy = resolveConciergeSettings(chatSettings, chat);
  const isDangerousChat = shouldUseUncensoredRoute(chat);
  const hasUncensoredImageProvider = Boolean(conciergePolicy.desk.imageProfileId);
  // The scene is cleaned — concealment in the crafter, sanitization of the
  // appearances — only for a Moderated chat bound for a moderated painter.
  // Everything else is crafted candidly:
  //
  // - the chat's own image profile is uncensored (`isUncensoredImageProfile`)
  //   → it accepts the scene, whatever the chat's state;
  // - the chat is Unmoderated → the operator asked for the scene as written.
  //   With an uncensored desk (and the Concierge on duty) it is routed there
  //   below; without one the ordinary painter gets it as written and a
  //   refusal is answered by the post-hoc failover, not by a draped sheet.
  //
  // A cleaned scene that the moderated painter refuses anyway is crafted
  // again, candidly, for the understudy the failover asks (step 10).
  //
  // "Try uncensored" (`payload.forceUncensored`) puts the Concierge's
  // uncensored understudy in the painter's chair for this one job, whatever
  // the chat's state, so its prompt is crafted candidly too. The lookup is
  // repeated here rather than trusted from the request: the chat may have
  // been Locked, or the understudy removed, while the job waited.
  let forcedUnderstudy: ImageUnderstudy | null = null;
  if (payload.forceUncensored) {
    const gate = await resolveImageRetryUnderstudy({
      userId: SINGLE_USER_ID,
      chat,
      chatSettings,
      // The chat's own painter, and every painter the refused backdrop's
      // trail names — in an Unmoderated chat that is the desk the scene went
      // straight to, which must not be handed it again.
      excludeProfileIds: [imageProfile.id, ...(payload.excludeImageProfileIds ?? [])],
    });
    if (!gate.ok) {
      logger.info('[StoryBackground] Uncensored retry abandoned at run time', {
        context: 'background-jobs.story-background',
        jobId: job.id,
        chatId: payload.chatId,
        reason: gate.reason,
        excludedImageProfileIds: payload.excludeImageProfileIds ?? [],
      });
      return;
    }
    forcedUnderstudy = gate.understudy;
    logger.debug('[StoryBackground] Uncensored retry understudy resolved', {
      context: 'background-jobs.story-background',
      jobId: job.id,
      chatId: payload.chatId,
      understudyProfileId: gate.understudy.profile.id,
      excludedImageProfileIds: payload.excludeImageProfileIds ?? [],
    });
  }
  const paintsOnUncensoredProfile = isUncensoredImageProfile(imageProfile, conciergePolicy);
  // Unmoderated and on duty with a desk configured → reroute up front.
  const routesDirectToDesk =
    forcedUnderstudy === null
    && !paintsOnUncensoredProfile
    && isDangerousChat && hasUncensoredImageProvider && conciergePolicy.routeDirect;
  const uncensoredImageTarget =
    forcedUnderstudy !== null || paintsOnUncensoredProfile || isDangerousChat;
  logger.debug('[StoryBackground] Concierge policy resolved', {
    context: 'background-jobs.story-background',
    jobId: job.id,
    conciergeSource: conciergePolicy.source,
    conciergeState: conciergePolicy.state,
    uncensoredImageTarget,
    paintsOnUncensoredProfile,
    routesDirectToDesk,
  });

  // For dangerous chats, use uncensored provider for all cheap LLM tasks
  if (isDangerousChat) {
    cheapLLMSelection = resolveUncensoredCheapLLMSelection(
      cheapLLMSelection!,
      true,
      conciergePolicy,
      allProfiles
    );
  }

  // 7. Fetch recent messages (needed for both scene context and appearance resolution)
  const chatEvents = await repos.chats.getMessages(payload.chatId);
  const recentMessages: ChatMessage[] = extractRoomConversation(chatEvents).slice(-20);

  // 8. Derive scene context AND resolve character appearances in parallel
  let sceneContext = payload.sceneContext || chat.title;

  // Build appearance inputs from loaded characters, enriched with equipped
  // wardrobe items. Equipped slots are arrays-per-slot; composites are
  // expanded via resolveEquippedOutfitForCharacter before flattening for
  // the appearance-resolution input.
  const appearanceInputs: AppearanceResolutionInput[] = [];
  const projectMountPointIds = await resolveProjectMountPointIds(chat.projectId);
  for (const figure of figures) {
    // The outfit is the real character's (mechanics); the body is the room's view.
    let equippedWardrobeItems: Array<{ slot: string; title: string; description?: string | null; imagePrompt?: string | null }> | undefined;
    try {
      equippedWardrobeItems = await equippedWardrobeItemsForAppearance(
        repos,
        payload.chatId,
        figure.characterId,
        projectMountPointIds,
      );
    } catch (err) {
      logger.warn('[StoryBackground] Failed to load equipped wardrobe items for character', {
        characterId: figure.characterId,
        chatId: payload.chatId,
        error: getErrorMessage(err),
      });
    }
    appearanceInputs.push({
      characterId: figure.characterId,
      characterName: figure.outward.name,
      physicalDescription: figure.outward.physicalDescription,
      equippedWardrobeItems,
    });
  }

  // Scene context prompt for appearance resolution
  const scenePromptForAppearance = payload.sceneContext || chat.title;

  // Build uncensored LLM selection once (used for appearance resolution and prompt crafting)
  let uncensoredLLMSelection: CheapLLMSelection | null = null;
  const uncensoredProfileId = conciergePolicy.desk.imagePromptProfileId;
  if (uncensoredProfileId) {
    const uncensoredProfile = allProfiles.find(p => p.id === uncensoredProfileId);
    if (uncensoredProfile) {
      uncensoredLLMSelection = selectionFromProfile(uncensoredProfile, { localBaseUrlFallback: true });
    }
  }

  // For appearance resolution: if the chat is already marked dangerous and we have an
  // uncensored provider, skip the safe provider entirely (it'll likely refuse anyway)
  const appearanceLLMSelection = (isDangerousChat && uncensoredLLMSelection)
    ? uncensoredLLMSelection
    : cheapLLMSelection;

  if (isDangerousChat && uncensoredLLMSelection) {
  }

  // The scene-context transcript is labelled by speaker, never by role.
  const sceneSpeakerNames = recentMessages.length > 0 && !sceneStateData
    ? await loadSpeakerNames(chat)
    : undefined;
  logger.debug('[StoryBackground] Resolved transcript speaker names', {
    jobId: job.id,
    chatId: payload.chatId,
    namedSeats: sceneSpeakerNames?.size ?? 0,
  });

  // Run scene context derivation and appearance resolution in parallel
  const [sceneResult, appearanceResolutionResult] = await Promise.all([
    // Scene context derivation
    recentMessages.length > 0 && !sceneStateData
      ? deriveSceneContext(
          {
            chatTitle: chat.title,
            contextSummary: chat.contextSummary,
            recentMessages,
            characterNames: figures.map(f => f.outward.name),
            speakerNames: sceneSpeakerNames,
          },
          cheapLLMSelection,
          SINGLE_USER_ID,
          payload.chatId
        )
      : Promise.resolve(null),
    // Appearance resolution
    appearanceInputs.length > 0
      ? resolveCharacterAppearances(
          appearanceInputs,
          recentMessages,
          scenePromptForAppearance,
          appearanceLLMSelection,
          SINGLE_USER_ID,
          payload.chatId,
          sceneStateData
        ).catch(error => {
          logger.warn('[StoryBackground] Appearance resolution failed, using defaults', {
            context: 'background-jobs.story-background',
            jobId: job.id,
            error: getErrorMessage(error),
          });
          return null;
        })
      : Promise.resolve(null),
  ]);

  // If we used scene state, set context directly
  if (sceneStateData) {
    const charActions = sceneStateData.characters
      .map(c => `${c.characterName}: ${c.action}`)
      .join('; ');
    sceneContext = `${sceneStateData.location}. ${charActions}`;

    logger.info('[StoryBackground] Used scene state for scene context', {
      context: 'background-jobs.story-background',
      jobId: job.id,
      location: sceneStateData.location,
    });
  } else if (sceneResult?.success && sceneResult.result) {
    // Process scene context result from LLM derivation
    sceneContext = sceneResult.result;
  } else if (recentMessages.length > 0) {
    logger.warn('[StoryBackground] Failed to derive scene context, using fallback', {
      context: 'background-jobs.story-background',
      jobId: job.id,
      error: sceneResult?.error,
      fallback: sceneContext,
    });
  }

  // Process appearance resolution result
  // If the safe LLM failed/refused (likely content refusal) and we haven't already
  // used the uncensored provider, retry with it
  let appearanceResult = appearanceResolutionResult;

  if (appearanceResult && !appearanceResult.llmResolved
      && appearanceInputs.length > 0
      && appearanceLLMSelection === cheapLLMSelection  // Only retry if we used the safe provider
      && uncensoredLLMSelection) {
    logger.info('[StoryBackground] Appearance resolution fell back to defaults (likely content refusal), retrying with uncensored profile', {
      context: 'background-jobs.story-background',
      jobId: job.id,
    });

    try {
      const retryResult = await resolveCharacterAppearances(
        appearanceInputs,
        recentMessages,
        scenePromptForAppearance,
        uncensoredLLMSelection,
        SINGLE_USER_ID,
        payload.chatId,
        sceneStateData
      );

      if (retryResult.llmResolved) {
        appearanceResult = retryResult;
        logger.info('[StoryBackground] Appearance resolution retry with uncensored profile succeeded', {
          context: 'background-jobs.story-background',
          jobId: job.id,
        });
      } else {
        logger.warn('[StoryBackground] Appearance resolution retry also fell back to defaults', {
          context: 'background-jobs.story-background',
          jobId: job.id,
        });
      }
    } catch (error) {
      logger.warn('[StoryBackground] Appearance resolution retry with uncensored profile failed', {
        context: 'background-jobs.story-background',
        jobId: job.id,
        error: getErrorMessage(error),
      });
    }
  } else if (appearanceResult && !appearanceResult.llmResolved && !uncensoredLLMSelection) {
  }

  // Extract appearances and apply the Concierge sanitization
  // As written, before the Concierge cleans them: a refused scene re-crafted
  // for the uncensored understudy (step 10) is described from these.
  const appearancesAsWritten = appearanceResult?.appearances ?? null;
  let resolvedAppearances = appearancesAsWritten;
  if (resolvedAppearances && resolvedAppearances.length > 0) {
    try {
      resolvedAppearances = await sanitizeAppearancesIfNeeded(
        resolvedAppearances,
        conciergePolicy,
        // Whether this scene's painter is uncensored — the chat's own profile,
        // the desk it is routed to, or the forced understudy — never whether
        // one exists somewhere (bug 133). An Unmoderated chat bound for a
        // moderated painter is not cleaned either: the sanitizer only acts
        // under a Moderated chat's pre-screen.
        forcedUnderstudy !== null || paintsOnUncensoredProfile || routesDirectToDesk,
        cheapLLMSelection,
        SINGLE_USER_ID,
        payload.chatId,
        // This crafter carries the concealment guidance, so an undressed
        // character is flagged for draping rather than re-dressed — the
        // re-dressed text would hand the crafter a different scene.
        'conceal'
      );
    } catch (error) {
      logger.warn('[StoryBackground] Appearance sanitization failed, using unsanitized', {
        context: 'background-jobs.story-background',
        jobId: job.id,
        error: getErrorMessage(error),
      });
    }
  }

  // Build character descriptions from resolved appearances (or fall back to simple logic)
  const describeCharacters = (appearances: typeof resolvedAppearances) => figures.map(figure => {
    const resolved = appearances?.find(a => a.characterId === figure.characterId);
    const char = figure.outward;

    // Derive a gender prefix from standard pronouns so image generators know
    // the character's sex ('' for a non-humanoid character).
    const genderPrefix = figureGenderPrefix(char);

    if (resolved) {
      const descParts = sceneDescriptionParts(resolved, genderPrefix);
      if (resolved.needsConcealment) {
        descParts.push(CONCEALMENT_MARKER);
        logger.debug('[StoryBackground] Character flagged for cinematic concealment', {
          context: 'background-jobs.story-background',
          jobId: job.id,
          characterId: figure.characterId,
        });
      }
      return {
        name: char.name,
        description: descParts.join('. '),
      };
    }

    // Fallback: simple first-description logic.
    const primary = char.physicalDescription;
    const descParts = sceneDescriptionParts(
      {
        physicalDescription: pickPhysicalDescription(primary, 'scene') || char.name,
        clothingDescription: '',
        humanoid: isHumanoid(primary),
      },
      genderPrefix,
    );
    return {
      name: char.name,
      description: descParts.join('. '),
    };
  });
  const characterDescriptions = describeCharacters(resolvedAppearances);


  // 9. Resolve default aesthetics (lantern=scene, aurora=figures) and the Ariel
  // Clause (per-character depiction guidelines). Both aesthetics resolve
  // project-over-global; the Ariel Clause reads each character's own vault,
  // and only for a figure the room sees as that very character.
  const projectOfficialMountPointId = await getProjectOfficialMountPointId(chat.projectId);
  const [sceneAesthetic, characterAesthetic] = await Promise.all([
    resolveAesthetic({ kind: 'lantern', projectOfficialMountPointId }),
    resolveAesthetic({ kind: 'aurora', projectOfficialMountPointId }),
  ]);
  const depictionGuidelines = await resolveDepictionGuidelines(
    figures.map(f => ({ character: f.character, outward: f.outward })),
  );

  // An Unmoderated chat with an uncensored desk goes straight to it
  // (`routeDirect`): its candid prompt is never offered to the ordinary
  // painter first when an uncensored one is to hand. A chat whose own image
  // profile is already uncensored stays on it.
  let primaryImageProfile: ImageProfile = imageProfile;
  let primaryImageKey: string = imageApiKey;
  if (forcedUnderstudy) {
    primaryImageProfile = forcedUnderstudy.profile;
    primaryImageKey = forcedUnderstudy.apiKey;
    logger.info('[StoryBackground] "Try uncensored": painting on the uncensored understudy', {
      context: 'background-jobs.story-background',
      jobId: job.id,
      profileId: primaryImageProfile.id,
      profileName: primaryImageProfile.name,
    });
  } else if (routesDirectToDesk) {
    const route = await resolveImageProviderForDangerousContent(
      imageProfile,
      imageApiKey,
      conciergePolicy,
      SINGLE_USER_ID,
    );
    if (route.rerouted) {
      primaryImageProfile = route.imageProfile;
      primaryImageKey = route.apiKey;
    }
    logger.info('[StoryBackground] Unmoderated chat: routed direct to the uncensored desk', {
      context: 'background-jobs.story-background',
      jobId: job.id,
      rerouted: route.rerouted,
      profileId: primaryImageProfile.id,
    });
  }

  // 9c. The Atlas: things named in the scene, the scene state, the recent
  // conversation or the scenario, with what each looks like — offered to the
  // crafter as a reference, never appended, so a thing named only in the
  // scenario is painted only when the crafter puts it in the scene. The view
  // is the cast's (a background is public). Never fails the job.
  let knownThings: KnownThing[] = [];
  try {
    const atlasView = await loadImageAtlasView(repos, { chat, path: 'story-background' });
    if (atlasView.entries.length > 0) {
      const people = await repos.characters.findAll();
      // Every seat's outward names are people's, not things — a disguise
      // that shares a term with an Atlas entry is someone in the room. The
      // depicted cast above holds only the present characters, so the whole
      // room is built here from the workspace in hand, on the same ledger
      // (no further reads).
      const atlasCast = await loadOutwardCast(chat, ROOM_VIEWER, {
        characters: people,
        charactersOnly: true,
        ledger: roomCast.ledger,
      });
      knownThings = resolveAtlasImageReferences({
        view: atlasView,
        texts: [
          sceneContext,
          ...(sceneStateData ? [sceneStateData.location, ...sceneStateData.characters.map(c => c.action)] : []),
          ...[...recentMessages].reverse().map(m => m.content),
          chat.scenarioText ?? null,
        ],
        people: people.map(c => ({ name: c.name, aliases: c.aliases ?? [] })),
        cast: atlasCast,
        path: 'story-background',
      });
    }
  } catch (err) {
    logger.warn('[StoryBackground] Could not resolve Atlas things for the background; continuing without them', {
      context: 'background-jobs.story-background',
      jobId: job.id,
      chatId: payload.chatId,
      error: getErrorMessage(err),
    });
  }
  if (knownThings.length > 0) {
    logger.debug('[StoryBackground] Offering Atlas things to the crafter', {
      context: 'background-jobs.story-background',
      jobId: job.id,
      chatId: payload.chatId,
      things: knownThings.map(t => t.name),
    });
  }

  // 10. Craft the background prompt using cheap LLM

  const craftResult = await craftStoryBackgroundPrompt(
    {
      sceneContext,
      characters: characterDescriptions,
      provider: primaryImageProfile.provider,
      sceneAesthetic,
      characterAesthetic,
      depictionGuidelines,
      uncensoredImageTarget,
      ...(knownThings.length > 0 && { knownThings }),
    },
    cheapLLMSelection,
    SINGLE_USER_ID,
    payload.chatId
  );

  let finalPrompt: string | undefined = craftResult.result;

  if (!craftResult.success) {
    // Actual error from the cheap LLM
    logger.warn('[StoryBackground] Failed to craft background prompt', {
      context: 'background-jobs.story-background',
      jobId: job.id,
      error: craftResult.error,
      timedOut: craftResult.timedOut === true,
    });
    // Nothing has been generated yet, so a timed-out prompt-craft is a pass
    // that never ran rather than an image that came out wrong. Fail the job so
    // it is retried and, failing that, visible (bug 107).
    throwIfLostToTimeout(craftResult, 'craft-story-background-prompt');
    return;
  }

  if (!finalPrompt) {
    // Success but empty result — treat as a silent content refusal
    logger.warn('[StoryBackground] Empty response from safe provider, treating as content refusal', {
      context: 'background-jobs.story-background',
      jobId: job.id,
      sceneContext,
    });

    if (uncensoredLLMSelection) {
      logger.info('[StoryBackground] Retrying prompt crafting with uncensored profile', {
        context: 'background-jobs.story-background',
        jobId: job.id,
      });

      const retryResult = await craftStoryBackgroundPrompt(
        {
          sceneContext,
          characters: characterDescriptions,
          provider: primaryImageProfile.provider,
          sceneAesthetic,
          characterAesthetic,
          depictionGuidelines,
          uncensoredImageTarget,
          ...(knownThings.length > 0 && { knownThings }),
        },
        uncensoredLLMSelection,
        SINGLE_USER_ID,
        payload.chatId
      );

      if (retryResult.success && retryResult.result) {
        finalPrompt = retryResult.result;
        logger.info('[StoryBackground] Retry with uncensored profile succeeded', {
          context: 'background-jobs.story-background',
          jobId: job.id,
          promptLength: finalPrompt.length,
        });
      } else {
        logger.warn('[StoryBackground] Retry with uncensored profile also failed', {
          context: 'background-jobs.story-background',
          jobId: job.id,
          error: retryResult.error,
        });
        return;
      }
    } else {
      logger.warn('[StoryBackground] No uncensored image prompt profile configured, cannot retry', {
        context: 'background-jobs.story-background',
        jobId: job.id,
      });
      return;
    }
  }

  // 9b. Ensure every workspace character mentioned in the prompt is enumerated.
  // The cheap LLM is given the participant list, but the scene context (chat
  // title, derived scene, or SceneState character actions) can name additional
  // characters who aren't current participants. Without a matching
  // `Name: appearance` entry the image provider invents an appearance for them.
  //
  // Participants are excluded: the crafter already received their full
  // descriptions and wove them into the scene (e.g. "On the left, Friday, a
  // woman with…"). Re-appending canonical `Friday: A woman. …` portraits on
  // top of that produces a divided/triptych image as the provider tries to
  // render both the integrated scene AND the portrait sidecards.
  //
  // Absent and removed participants of THIS chat are excluded too, for the
  // opposite reason: they were deliberately kept out of `payload.characterIds`
  // because they are not in the scene. Back-filling an appearance for one would
  // undo that — a crafter that picked their name out of the transcript would be
  // handed a portrait to render, putting them back in the frame by the side
  // door. A character absent here may still be enumerated when genuinely
  // unaffiliated with the chat, which is what this scan is for.
  // Held for the failover re-craft below, which re-runs this same enrichment
  // on the replacement prompt.
  // Each as the room would know them (the outward door), never the raw row.
  let nonParticipantCharacters: OutwardCharacter[] = [];
  try {
    const excludedIds = new Set(payload.characterIds);
    for (const p of chat.participants ?? []) {
      if (p.characterId && !isParticipantPresent(p.status)) excludedIds.add(p.characterId);
    }
    const userCharacters = await repos.characters.findAll();
    nonParticipantCharacters = userCharacters
      .filter(c => !excludedIds.has(c.id))
      .map(c => outwardOf(c, ROOM_VIEWER));
    const enrichResult = appendMissingCharacterEnumerations(
      finalPrompt!,
      nonParticipantCharacters,
      figures.map(f => f.outward),
    );
    if (enrichResult.added.length > 0) {
      logger.info('[StoryBackground] Appended missing character enumerations to prompt', {
        context: 'background-jobs.story-background',
        jobId: job.id,
        chatId: payload.chatId,
        added: enrichResult.added,
        promptLengthBefore: finalPrompt!.length,
        promptLengthAfter: enrichResult.prompt.length,
      });
      finalPrompt = enrichResult.prompt;
    } else {
      logger.debug('[StoryBackground] No missing character enumerations to append', {
        context: 'background-jobs.story-background',
        jobId: job.id,
        chatId: payload.chatId,
        promptLength: finalPrompt!.length,
      });
    }
  } catch (err) {
    logger.warn('[StoryBackground] Failed to scan prompt for missing character enumerations', {
      context: 'background-jobs.story-background',
      jobId: job.id,
      chatId: payload.chatId,
      error: getErrorMessage(err),
    });
  }


  // 10. Generate the image — through the Concierge's failover chokepoint.
  //
  // A refusal is retried once on an uncensored understudy while the Concierge
  // is on duty, in any chat that is not Locked (the chokepoint asks
  // `failoverAllowed` against the current state).
  //
  // A prompt crafted for a moderated painter — concealment guidance, cleaned
  // appearances — is not what the understudy should paint: it takes the scene
  // as written. So when the concealed prompt is refused and the chokepoint
  // asks the understudy, the prompt is crafted again, candidly, from the
  // appearances as written (`recraftForUnderstudy`). An already-candid prompt
  // (an Unmoderated chat, an uncensored profile, "Try uncensored") is resent
  // as it is. The refusal changes this one picture's prompt and nothing else:
  // the chat's state is the ledger's and `applyConciergeFlip`'s business.
  //
  // Backgrounds default to landscape; the shared builder maps that onto each
  // profile's own size / aspect ratio / prompt wording and attaches its LoRAs
  // and residual options. Natural style works better for ambient backgrounds,
  // so it is fixed.
  const firstPrompt: string = finalPrompt!;
  const promptWasConcealed = !uncensoredImageTarget;

  /**
   * The candid prompt for the understudy, or null to resend the concealed one
   * (every crafter failed, timed out or came back empty — a draped picture
   * beats none). The desk's image-prompt crafter writes it, or the cheap LLM;
   * if that one declines, the uncensored text understudy is asked once.
   */
  const recraftForUnderstudy = async (understudy: ImageProfile): Promise<string | null> => {
    const craftCandidly = (selection: CheapLLMSelection) => craftStoryBackgroundPrompt(
      {
        sceneContext,
        characters: describeCharacters(appearancesAsWritten),
        provider: understudy.provider,
        sceneAesthetic,
        characterAesthetic,
        depictionGuidelines,
        uncensoredImageTarget: true,
        ...(knownThings.length > 0 && { knownThings }),
      },
      selection,
      SINGLE_USER_ID,
      payload.chatId
    );
    const firstSelection = uncensoredLLMSelection ?? cheapLLMSelection;
    logger.info('[StoryBackground] Concealed prompt refused; re-crafting candidly for the uncensored understudy', {
      context: 'background-jobs.story-background',
      jobId: job.id,
      chatId: payload.chatId,
      understudyProfileId: understudy.id,
      usesUncensoredPromptProfile: uncensoredLLMSelection !== null,
    });
    try {
      let candid = await craftCandidly(firstSelection);
      if (!candid.success || !candid.result) {
        // The crafter demurred (an empty body is how a cheap model declines)
        // or failed. Ask the uncensored text understudy — the desk's text
        // profile, else any uncensored-compatible one — before giving up.
        const textUnderstudy = await resolveUncensoredTextUnderstudy({
          userId: SINGLE_USER_ID,
          conciergePolicy,
          exclude: firstSelection.connectionProfileId ? [firstSelection.connectionProfileId] : [],
        });
        if (textUnderstudy) {
          logger.info('[StoryBackground] Candid re-craft came back with nothing; asking the uncensored text understudy', {
            context: 'background-jobs.story-background',
            jobId: job.id,
            chatId: payload.chatId,
            firstProfileId: firstSelection.connectionProfileId,
            firstError: candid.error,
            textUnderstudyProfileId: textUnderstudy.profile.id,
            textUnderstudyName: textUnderstudy.profile.name,
          });
          candid = await craftCandidly(
            selectionFromProfile(textUnderstudy.profile, { localBaseUrlFallback: true }),
          );
        } else {
          logger.debug('[StoryBackground] No uncensored text understudy to re-craft with', {
            context: 'background-jobs.story-background',
            jobId: job.id,
            chatId: payload.chatId,
          });
        }
      }
      if (!candid.success || !candid.result) {
        logger.warn('[StoryBackground] Candid re-craft produced no prompt; resending the concealed one', {
          context: 'background-jobs.story-background',
          jobId: job.id,
          chatId: payload.chatId,
          error: candid.error,
          timedOut: candid.timedOut === true,
        });
        return null;
      }
      const enriched = appendMissingCharacterEnumerations(candid.result, nonParticipantCharacters, figures.map(f => f.outward));
      logger.debug('[StoryBackground] Candid re-craft ready for the understudy', {
        context: 'background-jobs.story-background',
        jobId: job.id,
        chatId: payload.chatId,
        promptLength: enriched.prompt.length,
        enumerationsAdded: enriched.added,
      });
      return enriched.prompt;
    } catch (err) {
      logger.warn('[StoryBackground] Candid re-craft failed; resending the concealed prompt', {
        context: 'background-jobs.story-background',
        jobId: job.id,
        chatId: payload.chatId,
        error: getErrorMessage(err),
      });
      return null;
    }
  };

  // The prompt the answering attempt was sent — what the file and the
  // Lantern's bubble record.
  let sentPrompt = firstPrompt;
  const attemptBackground: ImageAttempt = async (profile, key) => {
    const isUnderstudy = profile.id !== primaryImageProfile.id;
    const prompt = (isUnderstudy && promptWasConcealed)
      ? (await recraftForUnderstudy(profile)) ?? firstPrompt
      : firstPrompt;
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
  const fileId = crypto.randomUUID();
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
    let fileFolderPath: string | null;
    // The bridges transcode bitmap uploads to WebP; the FileEntry must
    // record the post-transcode mime, size and hash, not the input's.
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
      fileFolderPath = '/story-backgrounds/';
    } else {
      const lantern = await getLanternBackgroundsStore();
      if (!lantern) {
        throw new Error(
          'Lantern Backgrounds mount is not provisioned; cannot persist project-less story background.',
        );
      }
      const written = await writeLanternBackgroundToMountStore({
        filename: originalFilename,
        content: buffer,
        contentType: mimeType,
        subfolder: 'generated',
        ...linkMeta,
      });
      stored = written;
      fileFolderPath = null;
    }

    // No label: createGeneratedFileRow leaves `description` null (bug 132) —
    // the prompt is the account of record.
    await createGeneratedFileRow(repos, {
      id: fileId,
      userId: SINGLE_USER_ID,
      originalFilename,
      stored,
      ...picture,
      projectId: folderProjectId,
      folderPath: fileFolderPath,
    });

    if (!stored.linkId) {
      throw new Error('The storage bridge reported no link for the stored background');
    }
    linkId = stored.linkId;

    logger.info('[StoryBackground] Image saved successfully', {
      context: 'background-jobs.story-background',
      jobId: job.id,
      fileId,
      linkId,
    });
  } catch (error) {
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
    const project = await repos.projects.findById(payload.projectId);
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
    fileId,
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
  });
}
