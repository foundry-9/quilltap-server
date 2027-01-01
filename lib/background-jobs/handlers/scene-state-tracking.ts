/**
 * Scene State Tracking Job Handler
 *
 * Handles SCENE_STATE_TRACKING background jobs by deriving a structured
 * summary of the current scene: location, character actions, appearance, and clothing.
 * Uses the cheap LLM (or uncensored fallback for dangerous chats).
 */

import { BackgroundJob, type ChatEvent, MessageEvent, isParticipantPresent } from '@/lib/schemas/types';
import { SceneStateSchema } from '@/lib/schemas/chat.types';
import { getRepositories } from '@/lib/repositories/factory';
import { anchorProfileFor } from '@/lib/llm/chat-background-model';
import { getCheapLLMProvider, CheapLLMConfig, type CheapLLMSelection, resolveUncensoredCheapLLMSelection, selectionFromProfile } from '@/lib/llm/cheap-llm';
import { updateSceneState, extractRoomConversation, throwIfLostToTimeout } from '@/lib/memory/cheap-llm-tasks';
import { createSystemEvent } from '@/lib/services/system-events.service';
import { resolveConciergeSettings } from '@/lib/concierge/resolver';
import { shouldUseUncensoredRoute } from '@/lib/concierge/chat-override';
import { classifyContent } from '@/lib/services/dangerous-content/gatekeeper.service';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { loadSpeakerNames } from '@/lib/chat/speaker-names';
import type { SceneStateTrackingPayload } from '../queue-service';
import { describeEquippedOutfitTitleOnly } from '@/lib/wardrobe/resolve-equipped';
import { hashEquippedSlots, hasEquippedItems } from '@/lib/wardrobe/outfit-hash';
import { resolveProjectMountPointIds } from '@/lib/mount-index/tiered-mount-pool';
import type { EquippedSlots } from '@/lib/schemas/wardrobe.types';
import { isHumanoid, pickPhysicalDescription } from '@/lib/characters/physical-description';
import { loadOutwardCast, ROOM_VIEWER, type OutwardCharacter } from '@/lib/characters/outward';
import { MODEL_ROUTE_PREFERENCES, getInstanceSettings } from '@/lib/instance-settings';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getErrorMessage } from '@/lib/error-utils';
import { isReadFailure, isUnreadableError } from '@/lib/database/repository-errors';
import { countsAsVisibleMessage, isCharacterAuthoredMessage } from '@/lib/chat/chat-activity';
import { withoutSupersededSwipes } from '@/lib/chat/swipe-variants';

const logger = createServiceLogger('SceneStateTrackingHandler');

/**
 * The chat's events from the first line said since the last pass, and the two
 * lines before it, without the replies a regenerate replaced.
 *
 * The last pass left a count and a time, and the earlier of the two places
 * counts. The count is the chat's `messageCount`, so it is found among the rows
 * that is a count of (whispers and Staff notes too); it points too far on once
 * notes it counted have been swept. The time is when the pass was filed; it
 * points past what was said while the pass ran.
 */
function eventsSince(events: ChatEvent[], lastPass: { count: number; at: string }): ChatEvent[] {
  const live = withoutSupersededSwipes(events as MessageEvent[]) as ChatEvent[];
  const spoken = events.flatMap((event, index) => (isCharacterAuthoredMessage(event) ? [{ event, index }] : []));
  const next = events.filter(countsAsVisibleMessage)[lastPass.count];
  const byCount = next ? spoken.findIndex((line) => line.index >= events.indexOf(next)) : -1;
  const filedAt = Date.parse(lastPass.at);
  const byTime = spoken.findIndex((line) => Date.parse(line.event.createdAt) > filedAt);
  const firstNew = Math.min(...[byCount, byTime].map((at) => (at < 0 ? spoken.length : at)));
  if (firstNew <= 2) return live;
  const since = new Set(events.slice(spoken[firstNew - 2].index));
  return live.filter((event) => since.has(event));
}

export async function handleSceneStateTracking(job: BackgroundJob): Promise<void> {
  const payload = job.payload as unknown as SceneStateTrackingPayload;
  const repos = getRepositories();

  // 1. Load chat
  const chat = await repos.chats.findById(payload.chatId);
  if (!chat) {
    logger.warn('[SceneStateTracking] Chat not found, skipping', { jobId: job.id, chatId: payload.chatId });
    return;
  }

  // 2. Load characters. One whose vault cannot be read is left out, as one that
  // is gone; the scene of the others is still tracked.
  const characters = await Promise.all(payload.characterIds.map(async (id) => {
    try {
      return await repos.characters.findById(id);
    } catch (error) {
      if (!isUnreadableError(error) || isReadFailure(error)) throw error;
      logger.warn('[SceneStateTracking] A character cannot be read; the scene is tracked without it', {
        jobId: job.id, chatId: payload.chatId, characterId: id, error: getErrorMessage(error),
      });
      return null;
    }
  }));
  const validCharacters = characters.filter(c => c !== null);

  // 3. Get chat settings for cheap LLM
  const chatSettings = await getInstanceSettings({ require: MODEL_ROUTE_PREFERENCES });
  const availableProfiles = await repos.connections.findAll();

  // 4. Get connection profile (with fallback)
  let connectionProfile = await repos.connections.findById(payload.connectionProfileId);
  if (!connectionProfile) {
    logger.warn('[SceneStateTracking] Connection profile not found, trying fallback', {
      jobId: job.id, chatId: payload.chatId, connectionProfileId: payload.connectionProfileId,
    });
    connectionProfile = anchorProfileFor(chat, availableProfiles);
    if (!connectionProfile) {
      logger.warn('[SceneStateTracking] No available connection profiles, skipping', { jobId: job.id, chatId: payload.chatId });
      return;
    }
  }

  // 5. Get cheap LLM selection
  const cheapLLMConfig: CheapLLMConfig = {
    strategy: chatSettings?.cheapLLMSettings?.strategy || 'PROVIDER_CHEAPEST',
    userDefinedProfileId: chatSettings?.cheapLLMSettings?.userDefinedProfileId || undefined,
    defaultCheapProfileId: chatSettings?.cheapLLMSettings?.defaultCheapProfileId || undefined,
    fallbackToLocal: chatSettings?.cheapLLMSettings?.fallbackToLocal ?? true,
  };

  const isDangerousChat = shouldUseUncensoredRoute(chat);
  let cheapLLMSelection = getCheapLLMProvider(connectionProfile, cheapLLMConfig, availableProfiles);

  // Unmoderated chats use the uncensored desk to avoid content refusals (the
  // policy's `routeDirect`). Pass the chat so a Locked chat's policy empties
  // the desk and closes the failover.
  const conciergePolicy = resolveConciergeSettings(chatSettings, chat);
  if (isDangerousChat) {
    cheapLLMSelection = resolveUncensoredCheapLLMSelection(
      cheapLLMSelection,
      true,
      conciergePolicy,
      availableProfiles
    );
  }

  // Build uncensored LLM selection for pre-classification fallback and retries
  let uncensoredLLMSelection: CheapLLMSelection | null = null;
  const uncensoredProfileId = conciergePolicy.desk.imagePromptProfileId;
  if (uncensoredProfileId) {
    const uncensoredProfile = availableProfiles.find(p => p.id === uncensoredProfileId);
    if (uncensoredProfile) {
      uncensoredLLMSelection = selectionFromProfile(uncensoredProfile, { localBaseUrlFallback: true });
    }
  }

  // 6. Parse previous scene state if it exists
  let previousSceneState: Record<string, unknown> | null = null;
  let lastPass = { count: 0, at: '' };
  if (chat.sceneState) {
    try {
      const parsed = typeof chat.sceneState === 'string' ? JSON.parse(chat.sceneState) : chat.sceneState;
      const validated = SceneStateSchema.safeParse(parsed);
      if (validated.success) {
        previousSceneState = parsed;
        lastPass = { count: validated.data.updatedAtMessageCount, at: validated.data.updatedAt };
      }
    } catch {
    }
  }

  // 7. Get messages since last update (or all messages for first turn)
  const allEvents = await repos.chats.getMessages(payload.chatId);

  // For subsequent turns, only what was said since the last pass, and the two
  // lines before it. The place is found in the whole transcript, never in the
  // shorter list the model reads.
  const recentMessages = previousSceneState
    ? extractRoomConversation(eventsSince(allEvents, lastPass))
    : extractRoomConversation(allEvents).slice(-20); // First turn: use last 20 messages
  logger.debug('[SceneStateTracking] Read the conversation', {
    chatId: payload.chatId,
    events: allEvents.length,
    countAtLastUpdate: lastPass.count,
    lines: recentMessages.length,
  });

  if (recentMessages.length === 0) {
    logger.info('[SceneStateTracking] Nothing said in the room to read, skipping', {
      jobId: job.id, chatId: payload.chatId, events: allEvents.length, messageCount: chat.messageCount ?? 0,
    });
    return;
  }

  // 7b. Pre-classify content through the Concierge gatekeeper
  // The danger classification job runs in parallel and may not have completed yet,
  // so we classify the recent messages ourselves to decide provider routing.
  // A classifier scan: only when the chat's pre-screen is on (Moderated, opted in).
  if (!isDangerousChat && uncensoredLLMSelection && conciergePolicy.preScreen.enabled) {
    try {
      const sampleText = recentMessages.slice(-10)
        .map(m => m.content.substring(0, 300))
        .join('\n');

      if (sampleText.length > 0) {
        const classification = await classifyContent(
          sampleText,
          cheapLLMSelection,
          SINGLE_USER_ID,
          conciergePolicy,
          payload.chatId
        );

        if (classification.verdict === 'unknown') {
          logger.warn('[SceneStateTracking] The recent messages could not be classified; using the standard provider', {
            jobId: job.id,
            chatId: payload.chatId,
            why: classification.why,
          });
        } else if (classification.verdict === 'flagged') {
          logger.info('[SceneStateTracking] Content pre-classified as dangerous, routing to uncensored provider', {
            jobId: job.id,
            chatId: payload.chatId,
            score: classification.score,
            categories: classification.categories.map(c => c.category),
            provider: uncensoredLLMSelection.provider,
          });
          cheapLLMSelection = uncensoredLLMSelection;
        }
      }
    } catch (error) {
      // Fail open — use standard provider if classification fails
      logger.warn('[SceneStateTracking] Content pre-classification failed, using standard provider', {
        jobId: job.id,
        chatId: payload.chatId,
        error: getErrorMessage(error),
      });
    }
  }

  // 8. Build character baseline data — only include present (active/silent) participants
  const presentParticipantCharacterIds = new Set(
    chat.participants
      .filter(p => isParticipantPresent(p.status) && p.characterId)
      .map(p => p.characterId)
  );
  const presentCharacters = validCharacters.filter(c => c && presentParticipantCharacterIds.has(c.id));

  // The scene is a shared artefact: each character is named and described as
  // the room sees them. The wardrobe and the scenario stay on the real
  // character (mechanics run on the truth).
  const roomCast = await loadOutwardCast(chat, ROOM_VIEWER, { characters: new Map(validCharacters.map(c => [c!.id, c!])), charactersOnly: true });
  const outwardByCharacterId = new Map<string, OutwardCharacter>();
  for (const seat of roomCast.present()) {
    const characterId = seat.participant.characterId;
    if (characterId && !outwardByCharacterId.has(characterId)) outwardByCharacterId.set(characterId, seat.outward);
  }
  logger.debug('[SceneStateTracking] Built room cast for scene baselines', {
    jobId: job.id,
    chatId: payload.chatId,
    presentSeats: outwardByCharacterId.size,
  });

  // Build character baselines with equipped wardrobe items. Also capture each
  // character's raw equipped slots so we can hash them for the concise-clothing
  // cache below (the wardrobe only changes on an explicit edit, so a matching
  // hash lets us reuse the cached summary instead of re-summarizing).
  const projectTier = await resolveProjectMountPointIds(chat.projectId);
  const equippedSlotsByCharacterId = new Map<string, EquippedSlots | null>();
  const characterBaselines = await Promise.all(presentCharacters.map(async (char) => {
    let clothingDescription = '';

    // Load equipped wardrobe items for clothing description. Slots are
    // arrays-per-slot; composites are expanded to leaves before describing.
    try {
      const equippedSlots = await repos.chats.getEquippedOutfitForCharacter(payload.chatId, char!.id);
      equippedSlotsByCharacterId.set(char!.id, equippedSlots ?? null);
      if (equippedSlots) {
        clothingDescription = await describeEquippedOutfitTitleOnly(
          repos,
          char!.id,
          equippedSlots,
          projectTier,
        );
      }
    } catch (error) {
      logger.warn('[SceneStateTracking] Failed to load equipped wardrobe for character', {
        jobId: job.id,
        characterId: char!.id,
        error: getErrorMessage(error),
      });
    }

    const outward = outwardByCharacterId.get(char!.id);
    const body = outward ? outward.physicalDescription : char!.physicalDescription;
    return {
      characterId: char!.id,
      characterName: outward?.name ?? char!.name,
      physicalDescription: pickPhysicalDescription(body, 'scene'),
      // The tracker writes the appearance the Lantern later paints from, so it
      // is told a non-humanoid character has no body to describe.
      ...(isHumanoid(body) ? {} : { nonHumanoid: true }),
      clothingDescription,
      scenario: chat.scenarioText || char!.scenarios?.[0]?.content || undefined,
    };
  }));

  // 8b. Extract chat scenario context
  // Also include context summary if available (provides ongoing scene context)
  const chatScenarioParts: string[] = [];
  if (chat.contextSummary) {
    chatScenarioParts.push(`Story so far: ${chat.contextSummary}`);
  }
  const chatScenario = chatScenarioParts.length > 0
    ? chatScenarioParts.join('\n\n')
    : undefined;

  // 9. Call updateSceneState — the transcript is labelled by speaker, never by role.
  const speakerNames = await loadSpeakerNames(chat);
  const sceneStateInput = {
    previousSceneState,
    characters: characterBaselines,
    recentMessages,
    messageCount: chat.messageCount ?? 0,
    chatScenario,
    speakerNames,
  };
  logger.debug('[SceneStateTracking] Resolved transcript speaker names', {
    jobId: job.id,
    chatId: payload.chatId,
    namedSeats: speakerNames.size,
  });

  // Build uncensored fallback options for the built-in retry in executeCheapLLMTask —
  // a refusal retry, so only where the policy allows failover (on duty, not Locked).
  const uncensoredFallback = conciergePolicy.failoverAllowed ? {
    conciergePolicy,
    availableProfiles,
  } : undefined;
  logger.debug('[SceneStateTracking] Concierge policy for scene-state update', {
    jobId: job.id,
    chatId: payload.chatId,
    conciergeSource: conciergePolicy.source,
    preScreen: conciergePolicy.preScreen.enabled,
    failoverAllowed: conciergePolicy.failoverAllowed,
    hasUncensoredFallback: !!uncensoredFallback,
  });

  let result = await updateSceneState(
    sceneStateInput,
    cheapLLMSelection,
    SINGLE_USER_ID,
    payload.chatId,
    uncensoredFallback
  );

  // 9b. If the result looks like a content refusal (location "Unknown" or empty),
  // retry with uncensored provider if available and we haven't already used it
  const firstLocation = result.result?.location;
  const looksLikeRefusal = result.success && result.result &&
    (firstLocation === 'Unknown' || firstLocation === 'unknown' || !firstLocation);

  if (looksLikeRefusal && uncensoredLLMSelection && cheapLLMSelection !== uncensoredLLMSelection) {
    logger.info('[SceneStateTracking] Result looks like content refusal, retrying with uncensored provider', {
      jobId: job.id,
      chatId: payload.chatId,
      originalLocation: firstLocation,
      provider: uncensoredLLMSelection.provider,
    });

    const retryResult = await updateSceneState(
      sceneStateInput,
      uncensoredLLMSelection,
      SINGLE_USER_ID,
      payload.chatId
    );

    const retryLocation = retryResult.result?.location;
    if (retryResult.success && retryResult.result && retryLocation && retryLocation !== 'Unknown') {
      result = retryResult;
      cheapLLMSelection = uncensoredLLMSelection;
      logger.info('[SceneStateTracking] Retry with uncensored provider succeeded', {
        jobId: job.id, chatId: payload.chatId, location: retryLocation,
      });
    } else {
      logger.warn('[SceneStateTracking] Retry with uncensored provider also produced poor result', {
        jobId: job.id, chatId: payload.chatId,
        location: retryLocation,
        error: retryResult.error,
      });
    }
  }

  if (!result.success || !result.result) {
    logger.warn('[SceneStateTracking] Failed to derive scene state', {
      jobId: job.id, chatId: payload.chatId, error: result.error, timedOut: result.timedOut === true,
    });
    // A pass lost to a timeout is not a finished pass. Returning here would
    // mark the job COMPLETED over a scene state that was never derived, which
    // is how 99 SCENE_STATE_TRACKING jobs came back clean over 12 losses
    // (bug 107). Throwing hands it to `markFailed`: backed-off retry, then
    // DEAD with the reason attached. The job writes nothing until it succeeds,
    // so the re-run starts from the same place this one did.
    throwIfLostToTimeout(result, 'scene-state-tracking');
    return;
  }

  // 10. Add timestamp metadata to the result
  const sceneState = {
    ...result.result,
    updatedAt: new Date().toISOString(),
    updatedAtMessageCount: chat.messageCount ?? 0,
  };

  // 10b. Reconcile the concise clothing summary against the equipped wardrobe.
  // The cheap LLM now OWNS a concise, salience-based clothing line (already
  // capped at ~200 chars in updateSceneState). We cache that line keyed by the
  // equipped-outfit hash: while a character's wardrobe is physically unchanged
  // we reuse the cached summary (the outfit only changes on an explicit
  // wardrobe edit), and only re-take the LLM's freshly summarized line when the
  // hash moves. Characters with no equipped wardrobe keep the narrative-driven
  // line every turn (no hash to cache against).
  const prevClothingByCharacterId = new Map<string, { clothing: string | null; clothingHash: string | null }>();
  const prevCharacters = (previousSceneState as { characters?: unknown } | null)?.characters;
  if (Array.isArray(prevCharacters)) {
    for (const pc of prevCharacters) {
      if (pc && typeof pc === 'object' && typeof (pc as { characterId?: unknown }).characterId === 'string') {
        const rec = pc as { characterId: string; clothing?: unknown; clothingHash?: unknown };
        prevClothingByCharacterId.set(rec.characterId, {
          clothing: typeof rec.clothing === 'string' ? rec.clothing : null,
          clothingHash: typeof rec.clothingHash === 'string' ? rec.clothingHash : null,
        });
      }
    }
  }

  const sceneCharacters = sceneState.characters;
  if (sceneCharacters) {
    for (const sceneChar of sceneCharacters) {
      const slots = (sceneChar.characterId && equippedSlotsByCharacterId.get(sceneChar.characterId)) || null;
      if (hasEquippedItems(slots)) {
        const currentHash = hashEquippedSlots(slots);
        const prev = sceneChar.characterId ? prevClothingByCharacterId.get(sceneChar.characterId) : undefined;
        if (prev && prev.clothingHash === currentHash && prev.clothing) {
          // Wardrobe unchanged since the cached summary was derived — reuse it
          // verbatim so the line stays stable and we don't re-summarize.
          sceneChar.clothing = prev.clothing;
        }
        // else: keep the LLM's freshly summarized (and capped) clothing line.
        sceneChar.clothingHash = currentHash;
      } else {
        // No equipped wardrobe — clothing is narrative-driven; do not cache.
        sceneChar.clothingHash = null;
      }
    }
  }

  // 11. Create system event for token tracking
  if (result.usage) {
    await createSystemEvent(payload.chatId, {
      systemEventType: 'SCENE_STATE_TRACKING',
      description: `Scene state updated: ${sceneState.location || 'unknown location'}`,
      promptTokens: result.usage.promptTokens,
      completionTokens: result.usage.completionTokens,
      totalTokens: result.usage.totalTokens,
      provider: cheapLLMSelection.provider,
      modelName: cheapLLMSelection.modelName,
    });
  }

  // 12. Persist scene state to chat
  await repos.chats.update(payload.chatId, {
    sceneState,
  });

  logger.info('[SceneStateTracking] Scene state updated', {
    jobId: job.id,
    chatId: payload.chatId,
    location: sceneState.location,
    characterCount: sceneState.characters?.length ?? 0,
    presentCharacterCount: presentCharacters.length,
    messageCount: chat.messageCount,
    isDangerousChat,
  });
}
