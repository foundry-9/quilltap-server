/**
 * The scene picture: everything the chat knows right now, crafted into one
 * image prompt.
 *
 * A story background and the Generate Image dialog's "Use the scene" mode
 * (#594) build their prompt here, once: who is in the room and what each is
 * wearing (appearance resolution over the room's conversation and the
 * equipped wardrobe), where they are (a fresh scene state, else a scene
 * derived from the recent conversation), the aesthetics and the Ariel
 * Clause, the Atlas things named around the scene, and the Concierge's
 * decisions about this painter — concealment or candour, sanitized or
 * written appearances, a reroute to the uncensored desk, "Try uncensored".
 *
 * A story background passes no brief and gets an atmospheric backdrop. The
 * dialog passes the user's typed prompt as the brief: the crafter follows it
 * for subject and composition and takes the people, clothes and place from
 * the scene.
 *
 * What it answers is a plan, not a picture: the first prompt, the painter it
 * is for, and `promptFor(profile)`, the prompt the Concierge's failover
 * chokepoint sends to whichever profile it asks (a concealed prompt is
 * crafted again, candidly, for the uncensored understudy). Painting,
 * storing and announcing the picture stay with the caller.
 *
 * @module services/scene-picture/prepare
 */

import { getRepositories } from '@/lib/repositories/factory';
import { CONCEALMENT_MARKER, craftStoryBackgroundPrompt, deriveSceneContext, extractRoomConversation, throwIfLostToTimeout, type ChatMessage } from '@/lib/memory/cheap-llm-tasks';
import { parseStoredSceneState, isParticipantPresent, type ChatMetadata, type SceneState } from '@/lib/schemas/chat.types';
import { type CheapLLMSelection, resolveUncensoredCheapLLMSelection, selectionFromProfile } from '@/lib/llm/cheap-llm';
import { resolveCheapLLMSelectionForUser } from '@/lib/llm/cheap-llm-user-selection';
import { logger } from '@/lib/logger';
import { loadSpeakerNames } from '@/lib/chat/speaker-names';
import { buildNameRoster, scanNames, type RosterPerson } from '@/lib/chat/name-roster';
import { readGuidance } from '@/lib/image-gen/guidance-error';
import { getErrorMessage } from '@/lib/error-utils';
import {
  equippedWardrobeItemsForAppearance,
  resolveCharacterAppearances,
  sceneDescriptionParts,
  sanitizeAppearancesIfNeeded,
  type AppearanceResolutionInput,
} from '@/lib/image-gen/appearance-resolution';
import {
  resolveAesthetic,
  resolveDepictionGuidelines,
  getProjectOfficialMountPointId,
} from '@/lib/image-gen/aesthetic';
import { resolveConciergeSettings, type ResolvedConciergePolicy } from '@/lib/concierge/resolver';
import { shouldUseUncensoredRoute } from '@/lib/concierge/chat-override';
import { resolveImageProviderForDangerousContent } from '@/lib/services/dangerous-content/provider-routing.service';
import { resolveImageRetryUnderstudy } from '@/lib/services/dangerous-content/retry-uncensored';
import { isUncensoredImageProfile, resolveUncensoredTextUnderstudy, type ImageUnderstudy } from '@/lib/services/dangerous-content/understudy';
import { resolveProjectMountPointIds } from '@/lib/mount-index/tiered-mount-pool';
import { figureGenderPrefix } from '@/lib/characters/pronoun-gender';
import type { Character, ImageProfile } from '@/lib/schemas/types';
import { loadOutwardCast, outwardOf, ROOM_VIEWER, type OutwardCharacter } from '@/lib/characters/outward';
import { figureInCast, type DepictedFigure } from '@/lib/image-gen/depicted-figure';
import { isHumanoid, pickPhysicalDescription } from '@/lib/characters/physical-description';
import { loadImageAtlasView, resolveAtlasImageReferences, type KnownThing } from '@/lib/atlas/image-reference';
import { MODEL_ROUTE_PREFERENCES, getInstanceSettings } from '@/lib/instance-settings';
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

/** What a scene picture is asked to show. */
export interface ScenePictureInput {
  /** The chat, as loaded: its cast, scene state, Concierge state and project. */
  chat: ChatMetadata;
  /** The chat's painter (a story background) or the profile the user picked (the dialog). */
  imageProfile: ImageProfile;
  /** The key that profile sends (`resolveProfileApiKey`). */
  imageApiKey: string;
  /** The characters to depict: those present in the room, and any the brief pins. */
  characterIds: string[];
  /** What the scene is about when no scene state is fresh: usually the chat's title. */
  sceneContext?: string | null;
  /**
   * The user's instructions (#594): the crafter follows it for subject,
   * framing and composition, and takes the people, clothes and place from
   * the scene. Absent for a story background.
   */
  brief?: string | null;
  /** The figures the brief names by placeholder, each of whom must appear. */
  briefFigures?: string[];
  /** "Try uncensored": paint on the Concierge's uncensored understudy (a story background's retry). */
  forceUncensored?: boolean;
  /** With `forceUncensored`: profiles the refused picture's trail names, excluded from the lookup. */
  excludeImageProfileIds?: string[];
  /** Told when the scene has been read and the crafter is asked (the dialog's stage record). */
  onCrafting?: () => void;
  /** Fields folded into every log line (`context`, `jobId`, …). */
  logContext?: Record<string, unknown>;
}

/** A prompt ready to paint, and the painter it is for. */
export interface ScenePicturePlan {
  /** The prompt crafted for `primaryImageProfile`, with any missing enumerations appended. */
  firstPrompt: string;
  /** The painter asked first: the profile given, the uncensored desk, or the forced understudy. */
  primaryImageProfile: ImageProfile;
  primaryImageKey: string;
  conciergePolicy: ResolvedConciergePolicy;
  /** Set for "Try uncensored": the understudy in the painter's chair. */
  forcedUnderstudy: ImageUnderstudy | null;
  /** True when the chat is Unmoderated. */
  isDangerousChat: boolean;
  /** True when the Concierge's desk names an uncensored image profile. */
  hasUncensoredImageProvider: boolean;
  /** True when `firstPrompt` was crafted with cinematic concealment for a moderated painter. */
  promptWasConcealed: boolean;
  /**
   * The prompt to send to `profile`: `firstPrompt` for the primary painter;
   * for an understudy the failover asks after a concealed prompt was refused,
   * a candid re-craft (or `firstPrompt` if nobody writes one).
   */
  promptFor(profile: ImageProfile): Promise<string>;
}

/** Why no prompt was crafted. */
export type ScenePictureSkip =
  /** No connection profile can craft the prompt. */
  | { ok: false; reason: 'no-crafter'; error?: string }
  /** "Try uncensored" found no understudy at run time. */
  | { ok: false; reason: 'retry-abandoned'; error?: string }
  /** The crafter failed. */
  | { ok: false; reason: 'craft-failed'; error?: string }
  /** The crafter came back empty (a silent refusal) and no uncensored crafter wrote one. */
  | { ok: false; reason: 'craft-declined'; error?: string };

export type ScenePictureOutcome = { ok: true; plan: ScenePicturePlan } | ScenePictureSkip;

/**
 * Gather the scene and craft its prompt. Never paints. A crafter that timed
 * out throws (`throwIfLostToTimeout`), so a job is retried rather than
 * completing with nothing; every other way of producing no prompt is a
 * `ScenePictureSkip`.
 */
export async function prepareScenePicture(input: ScenePictureInput): Promise<ScenePictureOutcome> {
  const repos = getRepositories();
  const { chat, imageProfile, imageApiKey, characterIds } = input;
  const chatId = chat.id;
  const logContext = input.logContext ?? {};
  const brief = input.brief?.trim() || null;
  // Spread into every crafter call: nothing at all for a story background.
  const briefField = brief
    ? { brief, ...(input.briefFigures && input.briefFigures.length > 0 ? { briefFigures: input.briefFigures } : {}) }
    : {};
  logger.debug('[ScenePicture] Preparing a scene picture', {
    ...logContext,
    chatId,
    characterCount: characterIds.length,
    hasBrief: brief !== null,
    briefFigures: input.briefFigures ?? [],
  });

  // 4. Load character data for descriptions
  // One that cannot be read ends the picture: left out, they would be painted
  // from the brief or the scene without their depiction guidelines.
  const characters = await readGuidance(
    'the particulars of those pictured',
    () => Promise.all(characterIds.map(id => repos.characters.findById(id))),
    { ...logContext, chatId },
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
  logger.debug('[ScenePicture] Depicting the room cast', {
    ...logContext,
    chatId: chatId,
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
      logger.info('[ScenePicture] Using fresh scene state for context', {
        ...logContext,
        chatId: chatId,
        sceneStateAge: messageGap,
      });
    }
  }

  // 5. Get user's chat settings for cheap LLM configuration
  const chatSettings = await getInstanceSettings({ require: MODEL_ROUTE_PREFERENCES });

  // 6. Get cheap LLM selection for prompt crafting. The standard cheap LLM
  // makes the initial attempt at story backgrounds (the Concierge desk's
  // imagePromptProfileId is used as a retry fallback if the safe provider returns empty).
  const resolvedCheapLLM = await resolveCheapLLMSelectionForUser(repos, chatSettings);

  if (!resolvedCheapLLM) {
    logger.warn('[ScenePicture] No connection profiles available for prompt crafting', {
      ...logContext,
    });
    return { ok: false, reason: 'no-crafter' };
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
  // "Try uncensored" (`input.forceUncensored`) puts the Concierge's
  // uncensored understudy in the painter's chair for this one job, whatever
  // the chat's state, so its prompt is crafted candidly too. The lookup is
  // repeated here rather than trusted from the request: the chat may have
  // been Locked, or the understudy removed, while the job waited.
  let forcedUnderstudy: ImageUnderstudy | null = null;
  if (input.forceUncensored) {
    const gate = await resolveImageRetryUnderstudy({
      userId: SINGLE_USER_ID,
      chat,
      chatSettings,
      // The chat's own painter, and every painter the refused backdrop's
      // trail names — in an Unmoderated chat that is the desk the scene went
      // straight to, which must not be handed it again.
      excludeProfileIds: [imageProfile.id, ...(input.excludeImageProfileIds ?? [])],
    });
    if (!gate.ok) {
      logger.info('[ScenePicture] Uncensored retry abandoned at run time', {
        ...logContext,
        chatId: chatId,
        reason: gate.reason,
        excludedImageProfileIds: input.excludeImageProfileIds ?? [],
      });
      return { ok: false, reason: 'retry-abandoned' };
    }
    forcedUnderstudy = gate.understudy;
    logger.debug('[ScenePicture] Uncensored retry understudy resolved', {
      ...logContext,
      chatId: chatId,
      understudyProfileId: gate.understudy.profile.id,
      excludedImageProfileIds: input.excludeImageProfileIds ?? [],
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
  logger.debug('[ScenePicture] Concierge policy resolved', {
    ...logContext,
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
  const chatEvents = await repos.chats.getMessages(chatId);
  const recentMessages: ChatMessage[] = extractRoomConversation(chatEvents).slice(-20);

  // 8. Derive scene context AND resolve character appearances in parallel
  let sceneContext = input.sceneContext || chat.title;

  // Build appearance inputs from loaded characters, enriched with equipped
  // wardrobe items. Equipped slots are arrays-per-slot; composites are
  // expanded via resolveEquippedOutfitForCharacter before flattening for
  // the appearance-resolution input.
  const appearanceInputs: AppearanceResolutionInput[] = [];
  const projectTier = await resolveProjectMountPointIds(chat.projectId);
  for (const figure of figures) {
    // The outfit is the real character's (mechanics); the body is the room's view.
    let equippedWardrobeItems: Array<{ slot: string; title: string; description?: string | null; imagePrompt?: string | null }> | undefined;
    try {
      equippedWardrobeItems = await equippedWardrobeItemsForAppearance(
        repos,
        chatId,
        figure.characterId,
        projectTier,
      );
    } catch (err) {
      logger.warn('[ScenePicture] Failed to load equipped wardrobe items for character', {
        characterId: figure.characterId,
        chatId: chatId,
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
  // With a brief, the brief is the image prompt the appearances answer to (it
  // may say what someone is wearing); otherwise the scene's title.
  const scenePromptForAppearance = brief || input.sceneContext || chat.title;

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
  logger.debug('[ScenePicture] Resolved transcript speaker names', {
    ...logContext,
    chatId: chatId,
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
          chatId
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
          chatId,
          sceneStateData
        ).catch(error => {
          logger.warn('[ScenePicture] Appearance resolution failed, using defaults', {
            ...logContext,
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

    logger.info('[ScenePicture] Used scene state for scene context', {
      ...logContext,
      location: sceneStateData.location,
    });
  } else if (sceneResult?.success && sceneResult.result) {
    // Process scene context result from LLM derivation
    sceneContext = sceneResult.result;
  } else if (recentMessages.length > 0) {
    logger.warn('[ScenePicture] Failed to derive scene context, using fallback', {
      ...logContext,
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
    logger.info('[ScenePicture] Appearance resolution fell back to defaults (likely content refusal), retrying with uncensored profile', {
      ...logContext,
    });

    try {
      const retryResult = await resolveCharacterAppearances(
        appearanceInputs,
        recentMessages,
        scenePromptForAppearance,
        uncensoredLLMSelection,
        SINGLE_USER_ID,
        chatId,
        sceneStateData
      );

      if (retryResult.llmResolved) {
        appearanceResult = retryResult;
        logger.info('[ScenePicture] Appearance resolution retry with uncensored profile succeeded', {
          ...logContext,
        });
      } else {
        logger.warn('[ScenePicture] Appearance resolution retry also fell back to defaults', {
          ...logContext,
        });
      }
    } catch (error) {
      logger.warn('[ScenePicture] Appearance resolution retry with uncensored profile failed', {
        ...logContext,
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
        chatId,
        // This crafter carries the concealment guidance, so an undressed
        // character is flagged for draping rather than re-dressed — the
        // re-dressed text would hand the crafter a different scene.
        'conceal'
      );
    } catch (error) {
      logger.warn('[ScenePicture] Appearance sanitization failed, using unsanitized', {
        ...logContext,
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
        logger.debug('[ScenePicture] Character flagged for cinematic concealment', {
          ...logContext,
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
    logger.info('[ScenePicture] "Try uncensored": painting on the uncensored understudy', {
      ...logContext,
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
    logger.info('[ScenePicture] Unmoderated chat: routed direct to the uncensored desk', {
      ...logContext,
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
          // The brief first: a thing it names is meant to be in the picture.
          ...(brief ? [brief] : []),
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
    logger.warn('[ScenePicture] Could not resolve Atlas things for the background; continuing without them', {
      ...logContext,
      chatId: chatId,
      error: getErrorMessage(err),
    });
  }
  if (knownThings.length > 0) {
    logger.debug('[ScenePicture] Offering Atlas things to the crafter', {
      ...logContext,
      chatId: chatId,
      things: knownThings.map(t => t.name),
    });
  }

  // 10. Craft the background prompt using cheap LLM
  input.onCrafting?.();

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
      ...briefField,
    },
    cheapLLMSelection,
    SINGLE_USER_ID,
    chatId
  );

  let finalPrompt: string | undefined = craftResult.result;

  if (!craftResult.success) {
    // Actual error from the cheap LLM
    logger.warn('[ScenePicture] Failed to craft background prompt', {
      ...logContext,
      error: craftResult.error,
      timedOut: craftResult.timedOut === true,
    });
    // Nothing has been generated yet, so a timed-out prompt-craft is a pass
    // that never ran rather than an image that came out wrong. Fail the job so
    // it is retried and, failing that, visible (bug 107).
    throwIfLostToTimeout(craftResult, 'craft-story-background-prompt');
    return { ok: false, reason: 'craft-failed', error: craftResult.error };
  }

  if (!finalPrompt) {
    // Success but empty result — treat as a silent content refusal
    logger.warn('[ScenePicture] Empty response from safe provider, treating as content refusal', {
      ...logContext,
      sceneContext,
    });

    if (uncensoredLLMSelection) {
      logger.info('[ScenePicture] Retrying prompt crafting with uncensored profile', {
        ...logContext,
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
          ...briefField,
        },
        uncensoredLLMSelection,
        SINGLE_USER_ID,
        chatId
      );

      if (retryResult.success && retryResult.result) {
        finalPrompt = retryResult.result;
        logger.info('[ScenePicture] Retry with uncensored profile succeeded', {
          ...logContext,
          promptLength: finalPrompt.length,
        });
      } else {
        logger.warn('[ScenePicture] Retry with uncensored profile also failed', {
          ...logContext,
          error: retryResult.error,
        });
        return { ok: false, reason: 'craft-declined', error: retryResult.error };
      }
    } else {
      logger.warn('[ScenePicture] No uncensored image prompt profile configured, cannot retry', {
        ...logContext,
      });
      return { ok: false, reason: 'craft-declined' };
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
  // opposite reason: they were deliberately kept out of `characterIds`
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
    const excludedIds = new Set(characterIds);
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
      logger.info('[ScenePicture] Appended missing character enumerations to prompt', {
        ...logContext,
        chatId: chatId,
        added: enrichResult.added,
        promptLengthBefore: finalPrompt!.length,
        promptLengthAfter: enrichResult.prompt.length,
      });
      finalPrompt = enrichResult.prompt;
    } else {
      logger.debug('[ScenePicture] No missing character enumerations to append', {
        ...logContext,
        chatId: chatId,
        promptLength: finalPrompt!.length,
      });
    }
  } catch (err) {
    logger.warn('[ScenePicture] Failed to scan prompt for missing character enumerations', {
      ...logContext,
      chatId: chatId,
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
        ...briefField,
      },
      selection,
      SINGLE_USER_ID,
      chatId
    );
    const firstSelection = uncensoredLLMSelection ?? cheapLLMSelection;
    logger.info('[ScenePicture] Concealed prompt refused; re-crafting candidly for the uncensored understudy', {
      ...logContext,
      chatId: chatId,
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
          logger.info('[ScenePicture] Candid re-craft came back with nothing; asking the uncensored text understudy', {
            ...logContext,
            chatId: chatId,
            firstProfileId: firstSelection.connectionProfileId,
            firstError: candid.error,
            textUnderstudyProfileId: textUnderstudy.profile.id,
            textUnderstudyName: textUnderstudy.profile.name,
          });
          candid = await craftCandidly(
            selectionFromProfile(textUnderstudy.profile, { localBaseUrlFallback: true }),
          );
        } else {
          logger.debug('[ScenePicture] No uncensored text understudy to re-craft with', {
            ...logContext,
            chatId: chatId,
          });
        }
      }
      if (!candid.success || !candid.result) {
        logger.warn('[ScenePicture] Candid re-craft produced no prompt; resending the concealed one', {
          ...logContext,
          chatId: chatId,
          error: candid.error,
          timedOut: candid.timedOut === true,
        });
        return null;
      }
      const enriched = appendMissingCharacterEnumerations(candid.result, nonParticipantCharacters, figures.map(f => f.outward));
      logger.debug('[ScenePicture] Candid re-craft ready for the understudy', {
        ...logContext,
        chatId: chatId,
        promptLength: enriched.prompt.length,
        enumerationsAdded: enriched.added,
      });
      return enriched.prompt;
    } catch (err) {
      logger.warn('[ScenePicture] Candid re-craft failed; resending the concealed prompt', {
        ...logContext,
        chatId: chatId,
        error: getErrorMessage(err),
      });
      return null;
    }
  };

  return {
    ok: true,
    plan: {
      firstPrompt,
      primaryImageProfile,
      primaryImageKey,
      conciergePolicy,
      forcedUnderstudy,
      isDangerousChat,
      hasUncensoredImageProvider,
      promptWasConcealed,
      promptFor: async (profile: ImageProfile) => {
        const isUnderstudy = profile.id !== primaryImageProfile.id;
        return (isUnderstudy && promptWasConcealed)
          ? (await recraftForUnderstudy(profile)) ?? firstPrompt
          : firstPrompt;
      },
    },
  };
}
