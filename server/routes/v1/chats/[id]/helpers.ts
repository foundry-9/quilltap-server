/**
 * Chats API v1 - Helper Functions
 *
 * Shared helper functions for chat route handlers
 */

import { nameOfSeatNow, type SpeakerNamesChat } from '@/lib/chat/speaker-names';
import type { DisguiseLedger } from '@/lib/disguises/ledger';
import { z } from 'zod';
import { enrichWithDefaultImage, enrichWithApiKey } from '@/lib/api/middleware';
import { logger } from '@/lib/logger';
import { diagramStyleOrDefault } from '@/lib/markdown/diagrams';
import type { ChatMetadata, ChatParticipantBase, ParticipantStatus } from '@/lib/schemas/types';
import { seatRemovalRefusal } from '@/lib/schemas/participant-seats';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import { readOr } from '@/lib/database/repositories/read-or';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import type { RoomConversion } from '@/lib/database/repositories/chats-ops-context';
import {
  updateParticipantSchema,
  addParticipantSchema,
  chatUpdateRequestSchema,
  withManualRenameFlag,
} from '@/lib/api/contract/schemas/chats';
import {
  postHostStatusChangeAnnouncement,
  postHostRemoveAnnouncement,
  postHostSilentModeAnnouncement,
} from '@/lib/services/host-notifications/writer';
import { postProsperoConnectionProfileChangeAnnouncement } from '@/lib/services/prospero-notifications/writer';
import { applyConciergeFlip } from '@/lib/services/dangerous-content/manual-flip';
import {
  compileAllIdentityStacks,
  compileIdentityStackForParticipant,
} from '@/lib/services/system-prompt-compiler/compiler';
import { getErrorMessage } from '@/lib/error-utils';
import { loadJoiningCharacter, resolveSeatProfile, type SeatRefusal } from '@/lib/chat/seats/joining';
import { saveArrivingSeat, type PreparedArrival } from '@/lib/chat/opening/arrival';

type Repos = RepositoryContainer;

/**
 * Resolve a participant's character name for logging/announcements, falling
 * back to `'Unknown'` when the participant is user-controlled (no character) or
 * the character can't be loaded. Shared by every participant action handler.
 */
export async function resolveParticipantCharacterName(
  participant: { characterId?: string | null } | null | undefined,
  repos: Repos,
): Promise<string> {
  if (participant?.characterId) {
    const character = await repos.characters.findById(participant.characterId);
    if (character) return character.name;
  }
  return 'Unknown';
}

/**
 * The name a seat goes by now, for a Staff writer's line — the outward door's
 * `nameInForce` — falling back to the character row's own name when the seat
 * cannot be named. A writer that has just saved the seat passes the `ledger` it
 * holds: a read that failed there would lose the line.
 */
export async function resolveSeatNameInForce(
  chat: SpeakerNamesChat,
  participantId: string,
  fallback: string,
  ledger?: DisguiseLedger,
): Promise<string> {
  const inForce = await nameOfSeatNow(chat, participantId, { ledger });
  logger.debug('[Chats v1] Seat name in force resolved for a Staff line', {
    chatId: chat.id, participantId, fromBook: inForce !== undefined,
  });
  return inForce ?? fallback;
}

/**
 * Get enriched character data with default image
 */
export async function getEnrichedCharacter(characterId: string, repos: Repos) {
  const charData = await repos.characters.findById(characterId);
  if (!charData) return null;

  const defaultImage = await enrichWithDefaultImage(charData.defaultImageId, repos);

  return {
    id: charData.id,
    name: charData.name,
    title: charData.title,
    talkativeness: charData.talkativeness ?? 0.5,
    defaultImageId: charData.defaultImageId,
    defaultImage,
    defaultConnectionProfileId: charData.defaultConnectionProfileId,
    // Participant chips badge archived seats (character-archive spec §5.2).
    archivedAt: charData.archivedAt ?? null,
    // The Salon draws each speaker's diagrams in their own hand.
    diagramStyle: diagramStyleOrDefault(charData.diagramStyle),
  };
}

/**
 * Get enriched connection profile with API key info
 */
export async function getEnrichedConnectionProfile(profileId: string, repos: Repos) {
  const profile = await repos.connections.findById(profileId);
  if (!profile) return null;

  const apiKeyInfo = await enrichWithApiKey(profile.apiKeyId, repos);

  return {
    id: profile.id,
    name: profile.name,
    provider: profile.provider,
    modelName: profile.modelName,
    allowToolUse: profile.allowToolUse ?? true,
    apiKey: apiKeyInfo,
  };
}

/**
 * Enrich a participant with character and connection profile details
 */
export async function enrichParticipant(participant: ChatParticipantBase, repos: Repos) {
  if (participant.type !== 'CHARACTER') {
    throw new Error('Only CHARACTER participants are supported');
  }

  const character = participant.characterId
    ? await getEnrichedCharacter(participant.characterId, repos)
    : null;

  const connectionProfile = participant.connectionProfileId
    ? await getEnrichedConnectionProfile(participant.connectionProfileId, repos)
    : null;

  return {
    id: participant.id,
    type: participant.type,
    controlledBy: participant.controlledBy || 'llm',
    characterId: participant.characterId,
    displayOrder: participant.displayOrder,
    isActive: participant.isActive,
    status: participant.status || 'active',
    removedAt: participant.removedAt ?? null,
    hasHistoryAccess: participant.hasHistoryAccess,
    joinScenario: participant.joinScenario,
    character,
    connectionProfile,
    createdAt: participant.createdAt,
    updatedAt: participant.updatedAt,
  };
}

/**
 * Check the profiles a participant update names before anything is written.
 * Exported so `?action=update-participant` can refuse a stale profile before
 * the room-conversion gate converts an autonomous room for good (#688).
 */
export async function validateParticipantUpdate(
  data: Pick<z.infer<typeof updateParticipantSchema>, 'connectionProfileId' | 'imageProfileId'>,
  repos: Repos
): Promise<{ error: string; status: number } | null> {
  if (data.connectionProfileId) {
    const profile = await repos.connections.findById(data.connectionProfileId);
    if (!profile) {
      logger.debug('[Chats v1] Participant update refused: unknown connection profile', {
        connectionProfileId: data.connectionProfileId,
      });
      return { error: 'Connection profile not found', status: 404 };
    }
  }

  if (data.imageProfileId) {
    const profile = await repos.imageProfiles.findById(data.imageProfileId);
    if (!profile) {
      logger.debug('[Chats v1] Participant update refused: unknown image profile', {
        imageProfileId: data.imageProfileId,
      });
      return { error: 'Image profile not found', status: 404 };
    }
  }

  return null;
}

/** What a participant update changes, and what its announcements say of it. */
export interface ParticipantNotice {
  presenceChanged: boolean;
  /** Null when nothing is to be announced, or the seat has no character. */
  seatName: string | null;
  profileLabels: { oldProfileLabel: string | null; newProfileLabel: string | null } | null;
}

/** A seat's status, for rows of before the column had one. */
const statusOf = (seat: ChatParticipantBase | undefined) =>
  seat?.status || (seat?.isActive ? 'active' : (seat?.removedAt ? 'removed' : 'absent'));

/**
 * Read what the announcements of a participant update will say, before its
 * first write (which also converts an autonomous room the operator takes a seat in). The
 * room hears of a change from them, and a second try finds nothing changed to
 * announce, so a read that fails has to stop the change itself.
 */
export async function readParticipantNotice(
  chat: ChatMetadata,
  data: z.infer<typeof updateParticipantSchema>,
  repos: Repos,
): Promise<ParticipantNotice> {
  const { participantId } = data;
  const seat = chat.participants.find((p) => p.id === participantId);
  const oldConnectionProfileId = seat?.connectionProfileId ?? null;
  const profileChanged = data.connectionProfileId !== undefined && data.connectionProfileId !== oldConnectionProfileId;
  const presenceChanged = data.status
    ? data.status !== statusOf(seat)
    : data.isActive !== undefined && data.isActive !== seat?.isActive;
  const character = (profileChanged || presenceChanged) && seat?.characterId
    ? await repos.characters.findById(seat.characterId)
    : null;
  const seatName = character ? await resolveSeatNameInForce(chat, participantId, character.name) : null;
  const profileLabel = async (id: string | null | undefined) =>
    (id ? (await repos.connections.findById(id))?.name : null) ?? null;
  const profileLabels = profileChanged && seatName !== null
    ? {
        // A damaged profile must not hold on to the seat that is leaving it.
        oldProfileLabel: await readOr(null, () => profileLabel(oldConnectionProfileId), 'the notice does not name the profile the seat had'),
        newProfileLabel: await profileLabel(data.connectionProfileId),
      }
    : null;
  logger.debug('[Chats v1] Participant update read what it will announce', {
    chatId: chat.id, participantId, profileChanged, presenceChanged, named: seatName !== null,
  });
  return { presenceChanged, seatName, profileLabels };
}

/**
 * Handle participant update with impersonation sync. `notice` is what the
 * caller read already ({@link readParticipantNotice}); otherwise it is read here.
 * `convertRoom`: the operator takes the seat, so an autonomous room is converted
 * in the write that hands it over.
 */
export async function handleParticipantUpdate(
  chatId: string,
  data: z.infer<typeof updateParticipantSchema>,
  repos: Repos,
  notice?: ParticipantNotice,
  convertRoom?: RoomConversion,
): Promise<{ chat: ChatMetadata } | { error: string; status: number }> {
  const { participantId, ...participantData } = data;

  const invalid = await validateParticipantUpdate(participantData, repos);
  if (invalid) return invalid;

  const chat = await withStrictRepositoryFailures(() => repos.chats.findById(chatId));
  if (!chat) {
    return { error: 'Chat not found', status: 404 };
  }

  const oldParticipant = chat.participants.find((p) => p.id === participantId);
  const oldStatus = statusOf(oldParticipant);
  const { presenceChanged, seatName, profileLabels } = notice ?? await readParticipantNotice(chat, data, repos);

  const result = await repos.chats.updateParticipant(chatId, participantId, participantData, convertRoom ? { convertRoom } : undefined);
  if (!result) {
    return { error: 'Participant not found', status: 404 };
  }

  /** The chat as the last write here left it, should the re-read below fail. */
  let written = result;

  if (seatName !== null && profileLabels) {
    await postProsperoConnectionProfileChangeAnnouncement({ chatId, characterName: seatName, ...profileLabels });
  }

  if (participantData.controlledBy !== undefined) {
    const currentImpersonating = chat.impersonatingParticipantIds || [];
    const isCurrentlyImpersonating = currentImpersonating.includes(participantId);

    if (participantData.controlledBy === 'user' && !isCurrentlyImpersonating) {
      const newImpersonating = [...currentImpersonating, participantId];
      const updated = await repos.chats.update(chatId, {
        impersonatingParticipantIds: newImpersonating,
        ...(result.activeTypingParticipantId ? {} : { activeTypingParticipantId: participantId }),
      });
      if (!updated) return CHAT_NOT_FOUND;
      written = updated;
    } else if (participantData.controlledBy === 'llm' && isCurrentlyImpersonating) {
      const newImpersonating = currentImpersonating.filter((id) => id !== participantId);
      const updateData: Partial<ChatMetadata> = { impersonatingParticipantIds: newImpersonating };

      if (result.activeTypingParticipantId === participantId) {
        updateData.activeTypingParticipantId = newImpersonating[0] || null;
      }

      const updated = await repos.chats.update(chatId, updateData);
      if (!updated) return CHAT_NOT_FOUND;
      written = updated;
    }
    // Fall through to the shared tail: the status/isActive back-compat sync and
    // the identity-stack recompile below must run for a controlledBy patch too.
    // The finalChat re-read (further down) picks up the impersonation update.
  }

  // If status was explicitly set, sync isActive and have the Host announce the change
  if (participantData.status) {
    const newStatus = participantData.status;

    const isActive = newStatus === 'active' || newStatus === 'silent';
    const updated = await repos.chats.updateParticipant(chatId, participantId, {
      isActive,
      removedAt: newStatus === 'removed' ? new Date().toISOString() : null,
    });
    if (!updated) return CHAT_NOT_FOUND;
    written = updated;

    // The Host's announcement is how the other characters hear of it
    if (seatName !== null && presenceChanged) {
      if (newStatus === 'removed') {
        await postHostRemoveAnnouncement({ chatId, characterName: seatName, participantId });
      } else if (
        (oldStatus === 'active' || oldStatus === 'silent' || oldStatus === 'absent') &&
        (newStatus === 'active' || newStatus === 'silent' || newStatus === 'absent')
      ) {
        await postHostStatusChangeAnnouncement({
          chatId,
          characterName: seatName,
          participantId,
          oldStatus: oldStatus as ParticipantStatus,
          newStatus,
        });

        // Silent-mode whispers carry the full silent-mode rule directly to
        // the affected character (private). Replaces the per-turn system
        // prompt block.
        if (newStatus === 'silent' && oldStatus !== 'silent') {
          await postHostSilentModeAnnouncement({
            chatId,
            characterName: seatName,
            targetParticipantId: participantId,
            transition: 'enter',
          });
        } else if (oldStatus === 'silent' && newStatus !== 'silent') {
          await postHostSilentModeAnnouncement({
            chatId,
            characterName: seatName,
            targetParticipantId: participantId,
            transition: 'exit',
          });
        }
      }
    }
  }
  // Backward compat: if isActive was set without status, derive status
  if (participantData.isActive !== undefined && !participantData.status) {
    const newStatus = participantData.isActive ? 'active' : 'absent';
    const updated = await repos.chats.updateParticipant(chatId, participantId, { status: newStatus });
    if (!updated) return CHAT_NOT_FOUND;
    written = updated;

    // The Host's announcement is how the other characters hear of it
    if (seatName !== null && presenceChanged) {
      await postHostStatusChangeAnnouncement({
        chatId,
        characterName: seatName,
        participantId,
        oldStatus: oldParticipant?.isActive ? 'active' : 'absent',
        newStatus: newStatus as ParticipantStatus,
      });
    }
  }

  // Re-fetch to get the latest state after all updates. They are saved and
  // announced, so a failed read is no reason to report them as failed.
  const finalChat = await readOr<ChatMetadata | null>(
    written, () => repos.chats.findById(chatId), 'the answer shows the chat as the update itself left it',
  );

  // Phase H: invalidate the precompiled identity stack when the participant's
  // selected system prompt changes — that's a direct input to the stack
  // build. Other updates (impersonation, status, etc.) don't change the stack
  // for this participant, but a new user-controlled participant could affect
  // {{user}}/{{persona}} for everyone, so when controlledBy flips, or a seat
  // the operator plays comes or goes, we recompile all stacks. The save itself
  // has dropped what no longer holds (`ChatsRepository.update`), so one that
  // fails here leaves that seat's turns to build their own.
  if (finalChat) {
    try {
      const promptChanged =
        participantData.selectedSystemPromptId !== undefined &&
        oldParticipant?.selectedSystemPromptId !== participantData.selectedSystemPromptId;
      // Subprompts are baked into the stack too, so a change to the set in
      // play recompiles the same way (order-insensitive compare).
      const subpromptsChanged =
        participantData.selectedSubpromptIds !== undefined &&
        !sameIdSet(oldParticipant?.selectedSubpromptIds ?? [], participantData.selectedSubpromptIds);
      if (promptChanged || subpromptsChanged) {
        logger.debug('[Chats v1] Recompiling identity stack after participant prompt change', {
          chatId, participantId, promptChanged, subpromptsChanged,
        });
      }
      // Every seat's stack covers this one's.
      const now = finalChat.participants.find((p) => p.id === participantId);
      const playerCameOrWent = oldParticipant?.controlledBy === 'user' && statusOf(now) !== oldStatus;
      if (participantData.controlledBy !== undefined || playerCameOrWent) {
        await compileAllIdentityStacks(finalChat);
      } else if (promptChanged || subpromptsChanged || (oldStatus === 'removed' && statusOf(now) !== 'removed')) {
        await compileIdentityStackForParticipant(finalChat, participantId);
      }
    } catch (error) {
      logger.warn('[Chats v1] Failed to recompile identity stacks after participant update', {
        chatId, participantId,
        error: getErrorMessage(error),
      });
    }
  }

  return { chat: finalChat || result };
}

/** The chat went between two writes of one request. */
const CHAT_NOT_FOUND = { error: 'Chat not found', status: 404 };

/** Order-insensitive equality of two id lists. */
function sameIdSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((id) => set.has(id));
}

/**
 * Handle adding a new participant to a chat. An archived character is refused.
 * `prepared` is what the arrival settled first (`prepareArrival`): the seat is
 * saved with its disguise or not at all. `convertRoom`: and with the room's conversion.
 */
export async function handleAddParticipant(
  chatId: string,
  data: z.infer<typeof addParticipantSchema>,
  currentParticipantCount: number,
  repos: Repos,
  prepared: PreparedArrival,
  convertRoom?: RoomConversion,
): Promise<{ chat: ChatMetadata } | SeatRefusal | { error: string; status: number }> {
  if (!data.characterId) {
    return { error: 'characterId is required for CHARACTER participants', status: 400 };
  }

  const joining = await loadJoiningCharacter(data.characterId, repos);
  if ('error' in joining) return joining;
  const { character } = joining;

  const controlledBy = data.controlledBy || character.controlledBy || 'llm';
  const profile = await resolveSeatProfile(controlledBy, data.connectionProfileId, repos);
  if ('error' in profile) return profile;

  const seat = {
    type: 'CHARACTER' as const,
    characterId: data.characterId,
    controlledBy: controlledBy,
    connectionProfileId: profile.connectionProfileId,
    imageProfileId: data.imageProfileId || null,
    displayOrder: data.displayOrder ?? currentParticipantCount,
    isActive: true,
    status: 'active' as const,
    hasHistoryAccess: data.hasHistoryAccess ?? false,
    joinScenario: data.joinScenario || null,
  };
  const result = await saveArrivingSeat(chatId, prepared, (saved) => repos.chats.addParticipant(chatId, seat, saved), convertRoom);

  if (!result) {
    return CHAT_NOT_FOUND;
  }

  if (character.tags && character.tags.length > 0) {
    const existingTagIds = new Set(result.tags || []);
    const newTags = character.tags.filter((tagId: string) => !existingTagIds.has(tagId));

    if (newTags.length > 0) {
      const mergedTags = [...(result.tags || []), ...newTags];
      const updatedChat = await repos.chats.update(chatId, { tags: mergedTags });
      if (!updatedChat) return CHAT_NOT_FOUND;
      return { chat: updatedChat };
    }
  }

  return { chat: result };
}

/** Every seat's stored prompt again, once a seat the operator plays has left, stepped away or come back. Fails soft. */
async function recompileForPlayer(chat: ChatMetadata, participantId: string): Promise<void> {
  try {
    await compileAllIdentityStacks(chat);
    logger.debug('[Chats v1] Every stored prompt compiled again after a change to the operator\'s seats', { chatId: chat.id, participantId });
  } catch (error) {
    logger.warn('[Chats v1] Failed to recompile identity stacks; the turns build their own', {
      chatId: chat.id, participantId, error: getErrorMessage(error),
    });
  }
}

const PARTICIPANT_NOT_FOUND = { error: 'Participant not found', status: 404 };
const LAST_PARTICIPANT = { error: 'Cannot remove the last participant from a chat', status: 400 };

/**
 * Handle removing a participant from a chat. When the seat was one the operator
 * plays, the save has dropped every stored prompt, which were built from it;
 * they are compiled again here, and a turn without one builds its own.
 */
export async function handleRemoveParticipant(
  chatId: string,
  participantId: string,
  repos: Repos
): Promise<{ chat: ChatMetadata } | { error: string; status: number }> {
  try {
    const result = await repos.chats.removeParticipant(chatId, participantId);
    if (!result) {
      return PARTICIPANT_NOT_FOUND;
    }
    if (result.participants.find((p) => p.id === participantId)?.controlledBy === 'user') {
      await recompileForPlayer(result, participantId);
    }
    return { chat: result };
  } catch (error) {
    if (error instanceof Error && error.message.includes('last participant')) {
      return LAST_PARTICIPANT;
    }
    throw error;
  }
}

/** Everything a chat update can be refused for, or null. Reads only. */
async function refuseChatUpdate(
  chat: ChatMetadata,
  data: z.infer<typeof chatUpdateRequestSchema>,
  repos: Repos
): Promise<{ error: string; status: number } | null> {
  // The two shortcuts name the same columns as the fields under `chat`, so
  // each value sent is checked, whichever way it came.
  for (const templateId of new Set([data.roleplayTemplateId, data.chat?.roleplayTemplateId])) {
    if (templateId != null && !(await repos.roleplayTemplates.findById(templateId))) {
      return { error: 'Roleplay template not found', status: 404 };
    }
  }
  for (const imageProfileId of new Set([data.imageProfileId, data.chat?.imageProfileId])) {
    if (imageProfileId != null && !(await repos.imageProfiles.findById(imageProfileId))) {
      return { error: 'Image profile not found', status: 404 };
    }
  }
  // Moving a chat into a project never edits the roster — it is a
  // hand-curated access list (lib/projects/roster-access.ts).
  if (data.chat?.projectId != null && !(await repos.projects.findById(data.chat.projectId))) {
    return { error: 'Project not found', status: 404 };
  }
  if (data.removeParticipantId) {
    const refusal = seatRemovalRefusal(chat.participants, data.removeParticipantId);
    if (refusal === 'not-found') return PARTICIPANT_NOT_FOUND;
    if (refusal === 'last-present') return LAST_PARTICIPANT;
  }
  return null;
}

/**
 * Process all chat updates from a request. Every check comes before the first
 * write, so a refused update has saved nothing; the row's own fields are then
 * one write.
 */
export async function processChatUpdates(
  chatId: string,
  existingChat: ChatMetadata,
  validatedData: z.infer<typeof chatUpdateRequestSchema>,
  repos: Repos
): Promise<{ chat: ChatMetadata } | { error: string; status: number }> {
  let updatedChat = existingChat;

  const refusal = await refuseChatUpdate(existingChat, validatedData, repos);
  if (refusal) {
    logger.debug('[Chats v1] Update refused before any write', { chatId, ...refusal });
    return refusal;
  }

  // The Host's notice names the seat that goes. Read before the first write, so
  // that a name that cannot be read stops the update while nothing is saved.
  const leaving = validatedData.removeParticipantId
    ? existingChat.participants.find((p) => p.id === validatedData.removeParticipantId)
    : undefined;
  const leavingCharacter = leaving?.characterId ? await repos.characters.findById(leaving.characterId) : null;
  const leavingName = leaving && leavingCharacter
    ? await resolveSeatNameInForce(existingChat, leaving.id, leavingCharacter.name)
    : null;

  // `chat.scenarioText` feeds the {{scenario}} template variable in the
  // identity stack, so a change to it requires recompiling all stacks.
  // `updateChatSchema` deliberately does not expose the field — scenario
  // changes go through `?action=scenario` (`actions/scenario.ts`), which
  // recompiles and announces the revision. Keep it that way: a bare field
  // update here would skip both.
  const patch: Partial<ChatMetadata> = {
    ...(validatedData.roleplayTemplateId !== undefined && { roleplayTemplateId: validatedData.roleplayTemplateId }),
    ...(validatedData.imageProfileId !== undefined && { imageProfileId: validatedData.imageProfileId }),
    ...(validatedData.chat && withManualRenameFlag(validatedData.chat)),
  };
  if (Object.keys(patch).length > 0) {
    const result = await repos.chats.update(chatId, patch);
    if (!result) return CHAT_NOT_FOUND;
    updatedChat = result;
  }

  // Seats are added and edited only through `?action=add-participant` /
  // `?action=update-participant` (the room-conversion gate and `seatArrival`
  // live there); the PUT body no longer carries them (#687).

  // Turn mode (rotation / storyteller) has its own setter. Leaving
  // storyteller mode closes whatever round was still open.
  if (validatedData.turnMode) {
    const before = updatedChat.turnMode ?? 'rotation';
    await repos.chats.setTurnMode(chatId, validatedData.turnMode);
    if (before === 'storyteller' && validatedData.turnMode !== 'storyteller') {
      const { abandonStorytellerRound } = await import('@/lib/storyteller/round.service');
      await abandonStorytellerRound(chatId, 'abandoned');
    }
    const refetched = await readOr(null, () => repos.chats.findById(chatId), 'the answer shows the chat as it was, with its new turn mode');
    updatedChat = refetched ?? { ...updatedChat, turnMode: validatedData.turnMode };
    logger.info('[Chats v1] Turn mode set', { chatId, from: before, to: validatedData.turnMode });
  }

  // Per-chat Concierge state (Moderated / Unmoderated / Locked). Routed
  // through the one transition chokepoint so each change does the right DB
  // writes and posts the Concierge's announcement in one place.
  if (validatedData.conciergeState) {
    const flipResult = await applyConciergeFlip(chatId, validatedData.conciergeState, updatedChat);
    if (flipResult.changed) {
      const refetched = await readOr(null, () => repos.chats.findById(chatId), 'the answer shows the chat as it was, with its new Concierge state');
      const moderated = flipResult.newState === 'moderated';
      updatedChat = refetched ?? {
        ...updatedChat,
        conciergeMode: flipResult.newState,
        conciergeModeSetBy: moderated ? null : 'operator',
        conciergeModeReason: moderated ? null : 'manual',
      };
    }
  }

  if (validatedData.removeParticipantId) {
    const result = await handleRemoveParticipant(chatId, validatedData.removeParticipantId, repos);
    if ('error' in result) return result;
    updatedChat = result.chat;

    if (leavingName) {
      await postHostRemoveAnnouncement({
        chatId,
        characterName: leavingName,
        participantId: validatedData.removeParticipantId,
      });
    }
  }

  return { chat: updatedChat };
}
