/**
 * Chats API v1 - Participant Actions
 *
 * Handles add-participant, update-participant, remove-participant,
 * impersonate, stop-impersonate, and set-active-speaker actions
 */

import { logger } from '@/lib/logger';
import { notFound, badRequest, serverError, errorResponse, type ApiResponse } from '@/lib/api/responses';
import {
  impersonateSchema,
  stopImpersonateSchema,
  setActiveSpeakerSchema,
  addParticipantSchema,
  updateParticipantSchema,
  removeParticipantSchema,
} from '@/lib/api/contract/schemas/chats';
import { enrichParticipant, handleAddParticipant, handleParticipantUpdate, handleRemoveParticipant, readParticipantNotice, type ParticipantNotice, resolveParticipantCharacterName, resolveSeatNameInForce, validateParticipantUpdate } from '../helpers';
import type { RequestContext } from '@/lib/api/middleware';
import type { ChatMetadata, ChatParticipantBase } from '@/lib/schemas/types';
import { isParticipantPresent } from '@/lib/schemas/types';
import {
  postHostRemoveAnnouncement,
  postHostJoinScenarioAnnouncement,
  postHostRoomConvertedAnnouncement,
} from '@/lib/services/host-notifications/writer';
import { settleConvertedRoom } from '@/lib/services/chat-message/autonomous-room.service';
import { AUTONOMOUS_ROOM_CONVERSION_REQUIRED } from '@/lib/api/operator-seat';
import { compileIdentityStackForParticipant } from '@/lib/services/system-prompt-compiler/compiler';
import { prepareArrival, saveArrivingSeat, seatArrival } from '@/lib/chat/opening/arrival';
import { withdrawUnreadableSummaryCopies } from '@/lib/chat/summary-vault-copies';
import { loadJoiningCharacter, resolveSeatProfile, type SeatRefusal } from '@/lib/chat/seats/joining';
import type { DisguiseLedger } from '@/lib/disguises/ledger';
import type { GreenRoomNarrator } from '@/lib/chat/opening/narrator';
import { openNarrationStream } from '@/lib/chat/opening/narrator-frames';
import { sseStreamResponse } from '@/lib/services/chat-message';
import { getErrorMessage } from '@/lib/error-utils';
import { isReadFailure, stillThere } from '@/lib/database/repository-errors';
import type { RoomConversion } from '@/lib/database/repositories/chats-ops-context';
import { readOr } from '@/lib/database/repositories/read-or';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';

/**
 * Answer an add-participant request with the Green Room's narration of the
 * arrival, for a Salon that is watching (`narrate: true`).
 */
function narratedArrival(
  characterName: string,
  arrive: (narrator: GreenRoomNarrator) => Promise<void>,
): ApiResponse {
  return sseStreamResponse(openNarrationStream(async (narrator) => {
    narrator.phase('arrivals', `${characterName} arrives…`);
    narrator.status(`${characterName} arrives…`);
    await arrive(narrator);
  }));
}

/**
 * The gate before the operator takes a character in a chat (#671). In an
 * autonomous room that turns the room into an ordinary chat for good, so it
 * needs `convertToSalon: true`; without it the action is refused (409) and
 * nothing changes. Any other chat passes untouched. It writes nothing: the
 * caller saves the seat with `convertRoom`, which converts the room in the same
 * transaction, so a seat that is refused or not saved (#688) leaves the room as
 * it was. {@link roomConverted} follows a save that `converted` it: another window
 * may have done so first.
 */
function gateSeatInAutonomousRoom(
  chat: ChatMetadata,
  convertToSalon: boolean | undefined,
  what: string,
): { refusal: ApiResponse } | { convertRoom?: RoomConversion } {
  if (chat.chatType !== 'autonomous') return {};
  logger.debug('[Chats v1] The operator takes a character in an autonomous room', { chatId: chat.id, what, confirmed: !!convertToSalon });
  if (convertToSalon) return { convertRoom: { converted: false } };
  return {
    refusal: errorResponse(
      'Taking a character turns this autonomous room into an ordinary chat for good. Confirm to go ahead.',
      409,
      { code: AUTONOMOUS_ROOM_CONVERSION_REQUIRED },
    ),
  };
}

/** The seat is saved and the room converted with it: what is left to settle. */
async function roomConverted(chatId: string, what: string): Promise<void> {
  logger.info('[Chats v1] Autonomous room converted as the operator takes a character', { chatId, what });
  await settleConvertedRoom(chatId);
}

/**
 * The Host tells the room it now runs as an ordinary chat. The whole room reads
 * it, so it names the seat by the name in force; `characterName` stands in only
 * for a seat that cannot be named. A seat that arrives is announced after its
 * arrival, which is where a disguise is put on. Fails soft.
 */
async function announceRoomConverted(chat: ChatMetadata, participantId: string, characterName: string, ledger?: DisguiseLedger): Promise<void> {
  try {
    await postHostRoomConvertedAnnouncement({
      chatId: chat.id,
      characterNames: [await resolveSeatNameInForce(chat, participantId, characterName, ledger)],
    });
  } catch (error) {
    logger.warn('[Chats v1] Failed to post the room-converted notice', { chatId: chat.id, error: getErrorMessage(error) });
  }
}

/** Answer a character that gets no seat. */
function refuseSeat(chatId: string, characterId: string, refusal: SeatRefusal): ApiResponse {
  logger.debug('[Chats v1] Add-participant refused before anything was written', { chatId, characterId, ...refusal });
  return errorResponse(refusal.error, refusal.status, refusal.code ? { code: refusal.code } : {});
}

/**
 * A seat's details for the answer, read once the seat is saved. Null when they
 * cannot be read: the change stands, and a new seat has yet to arrive.
 */
const enrichSavedSeat = (seat: ChatParticipantBase, repos: RequestContext['repos']) =>
  readOr(null, () => enrichParticipant(seat, repos), 'the answer goes without the details of the seat that was saved');

/** A seat's name for the answer and the log, once the change to it is saved. */
const nameOfSavedSeat = (seat: ChatParticipantBase, repos: RequestContext['repos']) =>
  readOr('Unknown', () => resolveParticipantCharacterName(seat, repos), 'the change is saved and its answer goes without a name');

/**
 * Start impersonating a participant
 */
export async function handleImpersonate(
  req: Request,
  chatId: string,
  chat: ChatMetadata,
  { repos }: RequestContext
): Promise<ApiResponse> {
  const body = await req.json();
  const { participantId, convertToSalon } = impersonateSchema.parse(body);

  const participant = chat.participants.find((p) => p.id === participantId);
  if (!participant) {
    return notFound('Participant');
  }
  if (!isParticipantPresent(participant.status)) {
    return badRequest('Participant is not active or silent');
  }
  const characterName = await resolveParticipantCharacterName(participant, repos);
  const gate = gateSeatInAutonomousRoom(chat, convertToSalon, 'impersonate');
  if ('refusal' in gate) return gate.refusal;

  // Impersonation is a BEHAVIOR change, not a state change (Bug 44): the seat's
  // durable ownership (`controlledBy`) and connection profile stay exactly where
  // they were. `addImpersonation` — which records the id in
  // `impersonatingParticipantIds` and sets `activeTypingParticipantId` — is the
  // whole state change. The attribution and turn-taking resolvers honour that
  // overlay (see `isUserDrivenSeat`), so no column moves and no identity stack
  // recompiles. Not mutating `controlledBy` is what keeps the "user seat" stable
  // and the card's own Stop button reachable.
  const updatedChat = await repos.chats.addImpersonation(chatId, participantId, gate.convertRoom ? { convertRoom: gate.convertRoom } : undefined);
  if (!updatedChat) {
    return notFound('Chat');
  }
  if (gate.convertRoom?.converted) await roomConverted(chatId, 'impersonate');

  logger.info('[Chats v1] Impersonation started', { chatId, participantId, characterName });
  if (gate.convertRoom?.converted) await announceRoomConverted(updatedChat, participantId, characterName);

  return Response.json({
    success: true,
    participantId,
    characterName,
    impersonatingParticipantIds: updatedChat.impersonatingParticipantIds,
    activeTypingParticipantId: updatedChat.activeTypingParticipantId,
  });
}

/**
 * Stop impersonating a participant
 */
export async function handleStopImpersonate(
  req: Request,
  chatId: string,
  chat: ChatMetadata,
  { repos }: RequestContext
): Promise<ApiResponse> {
  const body = await req.json();
  const { participantId, newConnectionProfileId } = stopImpersonateSchema.parse(body);

  const participant = chat.participants.find((p) => p.id === participantId);
  if (!participant) {
    return notFound('Participant');
  }

  // Validate a profile that accompanies the hand-back *before* touching the
  // seat: refusing it after the impersonation was already removed handed the
  // seat back with no profile and answered 404 (#246).
  if (newConnectionProfileId) {
    const profile = await repos.connections.findById(newConnectionProfileId);
    if (!profile) {
      logger.debug('[Chats v1] Stop-impersonate refused: unknown connection profile', {
        chatId,
        participantId,
        newConnectionProfileId,
      });
      return notFound('Connection profile');
    }
  }

  // Impersonation is an overlay (Bug 44): the seat was never disturbed on start,
  // so there is nothing to restore. `removeImpersonation` — which drops the id
  // from `impersonatingParticipantIds` and re-points `activeTypingParticipantId`
  // — is the whole state change. No `controlledBy` write, no identity-stack
  // recompile.
  let updatedChat = await repos.chats.removeImpersonation(chatId, participantId);
  if (!updatedChat) {
    return notFound('Chat');
  }

  // A new connection profile may accompany the hand-back — the client's stop
  // flow offers one when the character has none, so a formerly-impersonated seat
  // isn't left LLM-controlled with no way to answer. This is a DELIBERATE seat
  // reassignment, a separate concern from stopping the impersonation: route it
  // through a plain participant update (profile only — `controlledBy` never
  // moved, so there is nothing to flip and nothing to recompile).
  if (newConnectionProfileId) {
    updatedChat = await repos.chats.updateParticipant(chatId, participantId, {
      connectionProfileId: newConnectionProfileId,
    });
    // The seat was handed back, but the profile was not stored.
    if (!updatedChat) return notFound('Participant');
  }

  const characterName = await nameOfSavedSeat(participant, repos);

  logger.info('[Chats v1] Impersonation stopped', { chatId, participantId, characterName });

  return Response.json({
    success: true,
    participantId,
    characterName,
    impersonatingParticipantIds: updatedChat.impersonatingParticipantIds || [],
    activeTypingParticipantId: updatedChat.activeTypingParticipantId || null,
    newConnectionProfileId: newConnectionProfileId || null,
  });
}

/**
 * Set the active typing participant
 */
export async function handleSetActiveSpeaker(
  req: Request,
  chatId: string,
  chat: ChatMetadata,
  { repos }: RequestContext
): Promise<ApiResponse> {
  const body = await req.json();
  const { participantId } = setActiveSpeakerSchema.parse(body);

  const participant = chat.participants.find((p) => p.id === participantId);
  if (!participant) {
    return notFound('Participant');
  }

  let impersonatingIds = chat.impersonatingParticipantIds || [];
  if (!impersonatingIds.includes(participantId)) {
    if (participant.controlledBy === 'user') {
      logger.info('[Chats v1] Auto-adding user-controlled participant to impersonation', {
        chatId,
        participantId,
      });
      impersonatingIds = [...impersonatingIds, participantId];
      stillThere(await repos.chats.update(chatId, { impersonatingParticipantIds: impersonatingIds }), 'The chat');
    } else {
      return badRequest('Participant is not being impersonated');
    }
  }

  const updatedChat = await repos.chats.setActiveTypingParticipant(chatId, participantId);
  if (!updatedChat) {
    return serverError('Failed to set active speaker');
  }

  const characterName = await nameOfSavedSeat(participant, repos);

  logger.info('[Chats v1] Active speaker set', { chatId, participantId, characterName });

  return Response.json({
    success: true,
    activeTypingParticipantId: participantId,
    characterName,
    impersonatingParticipantIds: impersonatingIds,
  });
}

/**
 * Add a new participant to the chat
 */
export async function handleAddParticipantAction(
  req: Request,
  chatId: string,
  chat: ChatMetadata,
  { user, repos }: RequestContext
): Promise<ApiResponse> {
  const body = await req.json();
  const { convertToSalon, ...validatedData } = addParticipantSchema.parse(body);

  // Everything the seat can be refused for comes before the room gate, which
  // comes before the save (#688).
  const joining = await loadJoiningCharacter(validatedData.characterId, repos);
  if ('error' in joining) return refuseSeat(chatId, validatedData.characterId, joining);
  const { character } = joining;

  // Check if character is already in the chat
  if (validatedData.type === 'CHARACTER' && validatedData.characterId) {
    const activeParticipant = chat.participants.find(
      (p) => p.type === 'CHARACTER' && p.characterId === validatedData.characterId && isParticipantPresent(p.status)
    );
    if (activeParticipant) {
      return badRequest('Character is already in this chat');
    }

    // Check for deactivated (silenced) participant — still in chat, just inactive
    const deactivatedParticipant = chat.participants.find(
      (p) => p.type === 'CHARACTER' && p.characterId === validatedData.characterId && p.status === 'absent'
    );
    if (deactivatedParticipant) {
      return badRequest('Character is already in this chat (currently deactivated)');
    }

    // Check for soft-deleted participant — reactivate instead of creating duplicate
    const removedParticipant = chat.participants.find(
      (p) => p.type === 'CHARACTER' && p.characterId === validatedData.characterId && p.status === 'removed'
    );
    if (removedParticipant) {
      const controlledBy = validatedData.controlledBy || removedParticipant.controlledBy || 'llm';
      // The profile it held may have been deleted while it was away. With none
      // held, the model speaks through the character's own default.
      const profile = await resolveSeatProfile(
        controlledBy,
        validatedData.connectionProfileId
          || removedParticipant.connectionProfileId
          || (controlledBy === 'llm' ? character.defaultConnectionProfileId : null),
        repos,
      );
      if ('error' in profile) return refuseSeat(chatId, validatedData.characterId, profile);
      // Before the seat is saved: what fails here keeps it out of the room.
      const prepared = await prepareArrival(
        repos, chatId,
        { character, participantId: removedParticipant.id, disguiseSelection: validatedData.disguiseSelection },
        { source: 'participant-added' },
      );
      const gate = controlledBy === 'user'
        ? gateSeatInAutonomousRoom(chat, convertToSalon, 'add-participant')
        : {};
      if ('refusal' in gate) return gate.refusal;
      const returning = {
        status: 'active' as const,
        isActive: true,
        removedAt: null,
        controlledBy,
        connectionProfileId: profile.connectionProfileId,
        displayOrder: chat.participants.filter(p => isParticipantPresent(p.status)).length,
        // Asked again at every arrival. Without the history, the chat begins for
        // the seat at this return (`historyCutFor`).
        ...(validatedData.hasHistoryAccess !== undefined ? { hasHistoryAccess: validatedData.hasHistoryAccess } : {}),
        ...(validatedData.joinScenario !== undefined ? { joinScenario: validatedData.joinScenario || null } : {}),
      };
      const updatedChat = await saveArrivingSeat(chatId, prepared, (saved) =>
        repos.chats.updateParticipant(chatId, removedParticipant.id, returning, saved), gate.convertRoom);
      if (!updatedChat) {
        return notFound('Participant');
      }
      if (gate.convertRoom?.converted) await roomConverted(chatId, 'add-participant');

      const reactivatedParticipant = updatedChat.participants.find(p => p.id === removedParticipant.id);
      const enrichedParticipant = reactivatedParticipant ? await enrichSavedSeat(reactivatedParticipant, repos) : null;

      logger.info('[Chats v1] Participant reactivated', {
        chatId, participantId: removedParticipant.id, characterName: character.name,
        controlledBy,
        hasHistoryAccess: reactivatedParticipant?.hasHistoryAccess,
        hasJoinNote: !!validatedData.joinScenario,
      });
      // Its vault may hold a summary written while it was away.
      if (!reactivatedParticipant?.hasHistoryAccess) await withdrawUnreadableSummaryCopies(updatedChat);

      // The returning seat arrives as every seat does. It keeps what it had
      // on unless the caller sent a new outfit.
      if (reactivatedParticipant?.characterId) {
        const characterId = reactivatedParticipant.characterId;
        const { joinScenario } = validatedData;
        const arrive = async (narrator?: GreenRoomNarrator) => {
          // The ledger the seat was saved with names it below; nothing reads it back.
          const { ledger } = prepared;
          try {
            await seatArrival(repos, chatId, {
              characterId,
              outfitSelection: validatedData.outfitSelection,
              redress: !!validatedData.outfitSelection,
            }, { source: 'participant-added', userId: user.id, narrator, chat: updatedChat, prepared });
          } finally {
            if (gate.convertRoom?.converted) await announceRoomConverted(updatedChat, removedParticipant.id, character.name, ledger);
          }
          // The history cannot say how it came back, so the note is told with
          // or without access to it.
          if (joinScenario) {
            await postHostJoinScenarioAnnouncement({
              chatId,
              characterName: await resolveSeatNameInForce(updatedChat, removedParticipant.id, character.name, ledger),
              targetParticipantId: removedParticipant.id,
              joinScenario,
            });
          }
        };
        if (validatedData.narrate) return narratedArrival(character.name, arrive);
        await arrive();
      }

      return Response.json({ participant: enrichedParticipant, chat: updatedChat }, { status: 200 });
    }
  }

  // Before the seat is saved, as for a returning seat.
  const prepared = await prepareArrival(
    repos, chatId, { character, disguiseSelection: validatedData.disguiseSelection }, { source: 'participant-added' },
  );

  // A seat the operator plays, by the request or by the character's own flag.
  let newSeatGate: { convertRoom?: RoomConversion } = {};
  if ((validatedData.controlledBy || character.controlledBy || 'llm') === 'user') {
    const gate = gateSeatInAutonomousRoom(chat, convertToSalon, 'add-participant');
    if ('refusal' in gate) return gate.refusal;
    newSeatGate = gate;
  }

  const result = await handleAddParticipant(chatId, validatedData, chat.participants.length, repos, prepared, newSeatGate.convertRoom);

  if ('error' in result) {
    if (result.status === 409) return errorResponse(result.error, 409, 'code' in result && result.code ? { code: result.code } : {});
    if (result.status === 404) return errorResponse(result.error, 404);
    if (result.status === 400) return badRequest(result.error);
    return serverError(result.error);
  }
  if (newSeatGate.convertRoom?.converted) await roomConverted(chatId, 'add-participant');

  const newParticipant = result.chat.participants.find(
    (p) => p.characterId === validatedData.characterId
  );

  const enrichedParticipant = newParticipant ? await enrichSavedSeat(newParticipant, repos) : null;

  logger.info('[Chats v1] Participant added', {
    chatId, participantId: newParticipant?.id, characterName: character.name,
    controlledBy: newParticipant?.controlledBy ?? validatedData.controlledBy ?? 'llm',
  });

  if (newParticipant) {
    // Dressed, packed, compiled, welcomed, announced and drawn — the one
    // arrival — then the scene the newcomer walks into, when one was given.
    const arrive = async (narrator?: GreenRoomNarrator) => {
      // As for a returning seat: no read of the ledger once the seat is saved.
      const { ledger } = prepared;
      try {
        await seatArrival(repos, chatId, {
          characterId: character.id,
          outfitSelection: validatedData.outfitSelection,
          redress: true,
        }, { source: 'participant-added', userId: user.id, narrator, chat: result.chat, prepared });
      } finally {
        if (newSeatGate.convertRoom?.converted) await announceRoomConverted(result.chat, newParticipant.id, character.name, ledger);
      }
      if (validatedData.joinScenario && !(validatedData.hasHistoryAccess ?? false)) {
        await postHostJoinScenarioAnnouncement({
          chatId,
          characterName: await resolveSeatNameInForce(result.chat, newParticipant.id, character.name, ledger),
          targetParticipantId: newParticipant.id,
          joinScenario: validatedData.joinScenario,
        });
      }
    };
    if (validatedData.narrate) return narratedArrival(character.name, arrive);
    await arrive();
  }

  return Response.json({ participant: enrichedParticipant, chat: result.chat }, { status: 201 });
}

/**
 * Force-rebuild the cached identity stack (system prompt prefix) for a single
 * participant. Used by the Participants sidebar "Rebuild system prompt"
 * button to pick up edits to the underlying character (manifesto, personality,
 * named systemPrompts, etc.) that aren't auto-invalidated by the compiler.
 */
export async function handleRebuildSystemPromptAction(
  req: Request,
  chatId: string,
  { repos }: RequestContext,
): Promise<ApiResponse> {
  const body = await req.json();
  const participantId = typeof body?.participantId === 'string' ? body.participantId : null;
  if (!participantId) {
    return badRequest('participantId is required');
  }

  const chat = await withStrictRepositoryFailures(() => repos.chats.findById(chatId));
  if (!chat) return notFound('Chat');

  const participant = chat.participants.find((p) => p.id === participantId);
  if (!participant) return notFound('Participant');

  if (participant.type !== 'CHARACTER' || participant.controlledBy === 'user') {
    return badRequest('System prompt rebuild is only available for LLM-controlled characters');
  }

  const characterName = await resolveParticipantCharacterName(participant, repos);

  try {
    await compileIdentityStackForParticipant(chat, participantId);
  } catch (error) {
    logger.error('[Chats v1] Manual system-prompt rebuild failed', {
      chatId, participantId, characterName,
      error: getErrorMessage(error),
    });
    if (isReadFailure(error)) throw error;
    return serverError('Failed to rebuild system prompt');
  }

  logger.info('[Chats v1] System prompt rebuilt manually', { chatId, participantId, characterName });

  const refreshedChat = await readOr(null, () => repos.chats.findById(chatId), 'the answer shows the chat as it was before the rebuild');
  return Response.json({ ok: true, chat: refreshedChat ?? chat });
}

/**
 * Update an existing participant
 */
export async function handleUpdateParticipantAction(
  req: Request,
  chatId: string,
  { repos }: RequestContext
): Promise<ApiResponse> {
  const body = await req.json();
  // Support both wrapped ({ updateParticipant: { ... } }) and unwrapped ({ participantId, ... }) formats
  const rawData = body.updateParticipant ?? body;
  const { convertToSalon, ...validatedData } = updateParticipantSchema.parse(rawData);

  // Capture pre-update state for logging
  const preChat = await withStrictRepositoryFailures(() => repos.chats.findById(chatId));
  const preParticipant = preChat?.participants.find((p) => p.id === validatedData.participantId);
  const preStatus = preParticipant?.status || (preParticipant?.isActive ? 'active' : 'absent');

  // Resolve character name for logging
  const characterName = await resolveParticipantCharacterName(preParticipant, repos);

  // Handing a seat to the operator in an autonomous room converts the room.
  let gate: { convertRoom?: RoomConversion } = {};
  let notice: ParticipantNotice | undefined;
  if (preChat && preParticipant && validatedData.controlledBy === 'user' && preParticipant.controlledBy !== 'user') {
    // An ordinary chat needs the operator in it, so the seat must be there once it is handed over.
    const present = isParticipantPresent(validatedData.status ?? preStatus)
      && (validatedData.status !== undefined || validatedData.isActive !== false);
    if (preChat.chatType === 'autonomous' && !present) {
      logger.debug('[Chats v1] Participant update refused: the seat would not be present in the converted room', {
        chatId, participantId: validatedData.participantId, preStatus, status: validatedData.status, isActive: validatedData.isActive,
      });
      return badRequest('To take a character in an autonomous room, the character must be active or silent in it.');
    }
    // Refuse a stale profile before anything is written (#688).
    const invalid = await validateParticipantUpdate(validatedData, repos);
    if (invalid) {
      logger.warn('[Chats v1] Participant update refused before the room gate', {
        chatId, participantId: validatedData.participantId, characterName,
        error: invalid.error, status: invalid.status,
      });
      return errorResponse(invalid.error, invalid.status);
    }
    // What the change is announced with is read first, too.
    notice = await readParticipantNotice(preChat, validatedData, repos);
    const checked = gateSeatInAutonomousRoom(preChat, convertToSalon, 'update-participant');
    if ('refusal' in checked) return checked.refusal;
    gate = checked;
  }

  const { participantId, ...updateFields } = validatedData;

  let result: Awaited<ReturnType<typeof handleParticipantUpdate>>;
  try {
    result = await handleParticipantUpdate(chatId, validatedData, repos, notice, gate.convertRoom);
  } finally {
    // The room is converted with the update's first write, whatever becomes of the later ones.
    if (preChat && gate.convertRoom?.converted) {
      await roomConverted(chatId, 'update-participant');
      await announceRoomConverted(preChat, participantId, characterName);
    }
  }

  if ('error' in result) {
    logger.warn('[Chats v1] Participant update failed', {
      chatId, participantId, characterName,
      error: result.error, status: result.status,
    });
    if (result.status === 404) return errorResponse(result.error, 404);
    if (result.status === 400) return badRequest(result.error);
    return serverError(result.error);
  }

  const updatedParticipant = result.chat.participants.find((p) => p.id === validatedData.participantId);
  const enrichedParticipant = updatedParticipant ? await enrichSavedSeat(updatedParticipant, repos) : null;
  const postStatus = updatedParticipant?.status || 'unknown';

  logger.info('[Chats v1] Participant updated', {
    chatId, participantId: validatedData.participantId, characterName,
    statusChange: preStatus !== postStatus ? `${preStatus} → ${postStatus}` : null,
    updatedFields: Object.keys(updateFields),
  });

  return Response.json({ participant: enrichedParticipant, chat: result.chat });
}

/**
 * Remove a participant from the chat
 */
export async function handleRemoveParticipantAction(
  req: Request,
  chatId: string,
  chat: ChatMetadata,
  { repos }: RequestContext
): Promise<ApiResponse> {
  const body = await req.json();
  const validatedData = removeParticipantSchema.parse(body);

  const participantToRemove = chat.participants.find((p) => p.id === validatedData.participantId);
  if (!participantToRemove) {
    logger.warn('[Chats v1] Participant removal failed: not found', {
      chatId, participantId: validatedData.participantId,
    });
    return notFound('Participant');
  }

  // Resolve character name for logging
  const characterName = await resolveParticipantCharacterName(participantToRemove, repos);
  const previousStatus = participantToRemove.status || (participantToRemove.isActive ? 'active' : 'absent');

  const activeCharacters = chat.participants.filter((p) => p.type === 'CHARACTER' && isParticipantPresent(p.status));
  if (activeCharacters.length <= 1 && participantToRemove.type === 'CHARACTER') {
    logger.warn('[Chats v1] Participant removal blocked: last character', {
      chatId, participantId: validatedData.participantId, characterName,
      activeCharacterCount: activeCharacters.length,
    });
    return badRequest('Cannot remove the last character from the chat');
  }

  // The Host's notice names the seat; read before it goes, since a second try would find it gone.
  const seatName = characterName === 'Unknown'
    ? null
    : await resolveSeatNameInForce(chat, validatedData.participantId, characterName);

  const result = await handleRemoveParticipant(chatId, validatedData.participantId, repos);

  if ('error' in result) {
    logger.warn('[Chats v1] Participant removal failed', {
      chatId, participantId: validatedData.participantId, characterName,
      error: result.error, status: result.status,
    });
    if (result.status === 404) return errorResponse(result.error, 404);
    if (result.status === 400) return badRequest(result.error);
    return serverError(result.error);
  }

  // Clean up impersonation state for removed participant. The cleanup update
  // happens after result.chat was captured, so the returned chat must reflect
  // it — otherwise the response still lists the removed participant in
  // impersonatingParticipantIds (stale client state until a refetch).
  let finalChat = result.chat;
  const currentImpersonating = result.chat.impersonatingParticipantIds || [];
  if (currentImpersonating.includes(validatedData.participantId)) {
    const cleanedIds = currentImpersonating.filter((id: string) => id !== validatedData.participantId);
    const updateData: Record<string, unknown> = { impersonatingParticipantIds: cleanedIds };
    if (result.chat.activeTypingParticipantId === validatedData.participantId) {
      updateData.activeTypingParticipantId = cleanedIds[0] || null;
    }
    const cleanedChat = await repos.chats.update(chatId, updateData);
    if (!cleanedChat) return notFound('Chat');
    finalChat = cleanedChat;
  }

  // A seat that has left can never collect what it was handed out of character,
  // and a pending row would keep its name on the composer's chip forever. Never
  // allowed to break the removal itself — the seat is already gone.
  try {
    const droppedInforms = await repos.chatInforms.deletePendingForParticipant(
      chatId,
      validatedData.participantId,
    );
    logger.debug('[Chats v1] Pending informs dropped with removed seat', {
      chatId, participantId: validatedData.participantId, droppedInforms,
    });
  } catch (error) {
    logger.warn('[Chats v1] Could not drop pending informs for removed seat', {
      chatId, participantId: validatedData.participantId,
      error: getErrorMessage(error),
    });
  }

  logger.info('[Chats v1] Participant removed', {
    chatId, participantId: validatedData.participantId, characterName,
    previousStatus,
  });

  if (seatName !== null) {
    await postHostRemoveAnnouncement({
      chatId,
      characterName: seatName,
      participantId: validatedData.participantId,
    });
  }

  return Response.json({ success: true, chat: finalChat });
}
