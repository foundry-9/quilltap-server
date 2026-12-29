/**
 * Chats API v1 - Turn Actions
 *
 * POST ?action=turn-nudge | turn-queue | turn-dequeue | turn-skip-user  `{ participantId }`
 * POST ?action=turn-query  (no body) — the next speaker; a POST because a spent
 *   rotation is redrawn and stored to answer it.
 *
 * `TURN_ACTION_KINDS` maps the action names to the turn-action kinds.
 */

import { loadSeatNameTerms } from '@/lib/characters/outward/seat-names';
import { loadSpeakerNames, nameInForce } from '@/lib/chat/speaker-names';
import { logger } from '@/lib/logger';
import { notFound, badRequest, type ApiResponse } from '@/lib/api/responses';
import {
  selectNextSpeaker,
  calculateTurnStateFromHistory,
  nudgeParticipant,
  addToQueue,
  removeFromQueue,
  getQueuePosition,
  parseTurnQueue,
  loadRoomCharacters,
  findUserParticipant,
  getSelectionExplanation,
  computeSpokenThisCycleAfterSkip,
  computeCycleOrderAfterSkip,
  parseCycleOrder,
  resolveCycleOrder,
  computeSkipEligibility,
  qualifiesForTurnSkipping,
  isUsersTurn,
  isUserDrivenSeat,
} from '@/lib/chat/turn-manager';
import { postHostTurnPassAnnouncement } from '@/lib/services/host-notifications/writer';
import { turnActionSchema } from '@/lib/api/contract/schemas/chats';
import type { RequestContext } from '@/lib/api/middleware';
import { readJsonBody } from '@/lib/api/request-body';
import type { TurnState } from '@/lib/chat/turn-manager';
import type { ChatMetadata, MessageEvent } from '@/lib/schemas/types';
import { isParticipantPresent } from '@/lib/schemas/chat.types';
import { resolveChatSetting } from '@/lib/settings/chat-ladder';

/** The `?action=` names and the turn action each one is. */
export const TURN_ACTION_KINDS = {
  'turn-nudge': 'nudge',
  'turn-queue': 'queue',
  'turn-dequeue': 'dequeue',
  'turn-query': 'query',
  'turn-skip-user': 'skipUserTurn',
} as const;

export type TurnActionKind = (typeof TURN_ACTION_KINDS)[keyof typeof TURN_ACTION_KINDS];

/**
 * Process a turn action. `kind` comes from the `?action=` name.
 */
export async function handleTurnAction(
  req: Request,
  chatId: string,
  chat: ChatMetadata,
  { repos }: RequestContext,
  kind: TurnActionKind,
): Promise<ApiResponse> {
  const body = (await readJsonBody(req, {})) as Record<string, unknown>;
  const parsed = turnActionSchema.parse({ ...body, action: kind });
  const turnAction = parsed.action;
  const participantId = 'participantId' in parsed ? parsed.participantId : undefined;

  // For non-query actions, validate the target participant
  if (turnAction !== 'query') {
    const participant = chat.participants.find((p) => p.id === participantId);
    if (!participant) {
      return notFound('Participant');
    }
    if (!isParticipantPresent(participant.status)) {
      return badRequest('Participant is not active');
    }
    if (turnAction === 'skipUserTurn' && !isUserDrivenSeat(participant, chat.impersonatingParticipantIds)) {
      // A seat the human is impersonating (Bug 44 overlay) is skippable too,
      // even though its durable `controlledBy` is still `'llm'`.
      return badRequest('Only user-controlled participants can be skipped');
    }
  }

  const userParticipant = findUserParticipant(chat.participants);
  const userParticipantId = userParticipant?.id ?? null;

  const messages = await repos.chats.getMessages(chatId);
  const messageEvents = messages.filter(
    (m): m is typeof m & { type: 'message' } => m.type === 'message'
  ) as unknown as MessageEvent[];

  let turnState = calculateTurnStateFromHistory({
    messages: messageEvents,
    participants: chat.participants,
    userParticipantId,
    spokenThisCycleParticipantIds: chat.spokenThisCycleParticipantIds,
    cycleOrderParticipantIds: chat.cycleOrderParticipantIds,
  });

  // What this action does to the queue. Applied to the queue as the row holds
  // it when the answer is written, below, not to the one read here.
  let changeQueue = (state: TurnState): TurnState => state;

  // Pre-computed cycle updates for skipUserTurn — written below alongside
  // the turn queue.
  let skipCycleUpdate: string | null | undefined = undefined;
  let skipOrderUpdate: string | null | undefined = undefined;

  // Every seat by its name in force (the outward door), for the Host's
  // turn-pass line and the names this answer reports.
  const speakerNames = await loadSpeakerNames(chat);
  logger.debug('[Chats v1] Turn action names seats by the name in force', {
    chatId, turnAction, seats: chat.participants.length,
  });

  switch (turnAction) {
    case 'nudge':
      changeQueue = (state) => nudgeParticipant(state, participantId!);
      break;
    case 'queue':
      changeQueue = (state) => addToQueue(state, participantId!);
      break;
    case 'dequeue':
      changeQueue = (state) => removeFromQueue(state, participantId!);
      break;
    case 'query':
      // Read-only: just compute next speaker from current state
      break;
    case 'skipUserTurn': {
      // Turn-skipping only applies to genuine group scenes; in a one-on-one the
      // Skip button behaves as it always did — no must-speak guard and no Host
      // turn-pass note. (source: shared qualifiesForTurnSkipping.)
      const turnSkippingApplies = qualifiesForTurnSkipping(chat.participants);
      const skipParticipant = chat.participants.find(p => p.id === participantId);
      const skipChar = skipParticipant?.characterId
        ? await repos.characters.findById(skipParticipant.characterId)
        : null;
      // Must-speak guard: when every OTHER active character has already passed
      // since the last substantive message, the floor falls to this participant
      // and the human is refused the skip. Only `all-others-skipped` blocks a
      // human — when the feature is toggled off, `feature-disabled` fires first
      // and the human is never blocked. (source: shared computeSkipEligibility.)
      if (turnSkippingApplies && skipChar) {
        const seatTerms = await loadSeatNameTerms(chat, participantId!);
        const skipTerms = seatTerms?.ownTerms ?? [];
        const eligibility = computeSkipEligibility({
          events: messageEvents,
          participants: chat.participants,
          respondingParticipantId: participantId!,
          respondingCharacter: skipTerms.length > 0
            ? { name: skipTerms[0], aliases: skipTerms.slice(1) }
            : skipChar,
          otherSeats: seatTerms?.others ?? [],
          summoned: false,
          turnSkippingEnabled: resolveChatSetting('turnSkipping', { chat }).value,
        });
        if (eligibility.mustSpeakReason === 'all-others-skipped') {
          return badRequest(`Everyone else has passed — it falls to ${skipChar.name} to say something.`);
        }
      }

      // Record the user-controlled participant as having "taken" their turn,
      // and treat them as the last speaker so the next pick excludes them.
      skipCycleUpdate = computeSpokenThisCycleAfterSkip(
        participantId!,
        chat.participants,
        chat.spokenThisCycleParticipantIds,
      );
      if (skipCycleUpdate !== null) {
        try {
          const parsed = JSON.parse(skipCycleUpdate);
          if (Array.isArray(parsed)) {
            turnState = {
              ...turnState,
              spokenSinceUserTurn: parsed.filter((id): id is string => typeof id === 'string'),
            };
          }
        } catch {
          // Fall back to manual append; cycle wrap won't be observed locally.
          if (!turnState.spokenSinceUserTurn.includes(participantId!)) {
            turnState = {
              ...turnState,
              spokenSinceUserTurn: [...turnState.spokenSinceUserTurn, participantId!],
            };
          }
        }
      }
      // A skipped seat leaves the cycle's rotation exactly as a posted message
      // would take it out — the turn was theirs and it has been used.
      skipOrderUpdate = computeCycleOrderAfterSkip(participantId!, chat.cycleOrderParticipantIds);
      if (skipOrderUpdate !== null && skipOrderUpdate !== undefined) {
        turnState = { ...turnState, cycleOrder: parseCycleOrder(skipOrderUpdate) };
      }
      turnState = { ...turnState, lastSpeakerId: participantId! };
      // Queued as well, the seat has now had the turn it waited for.
      changeQueue = (state) => removeFromQueue(state, participantId!);
      // Post a Host turn-pass record so human passes feed the same stall guard
      // as LLM passes — but only in chats where turn-skipping applies. In a
      // one-on-one, skipping the user's turn stays a quiet rotation advance.
      // Errors are swallowed by the writer contract.
      if (turnSkippingApplies) {
        await postHostTurnPassAnnouncement({
          chatId,
          characterName: (skipChar ? nameInForce(speakerNames, participantId) : undefined) ?? skipChar?.name ?? 'The player',
          participantId: participantId!,
          source: 'user',
        });
      }
      break;
    }
  }

  // Every present seat, user-driven ones included. Besides feeding the draw its
  // talkativeness, this is what lets the response name a user seat instead of
  // reporting the human's own character as `null` / "Unknown".
  const charactersMap = await loadRoomCharacters(repos, chat.participants);

  // `query` is read-only in every other respect, but a spent rotation still has
  // to be redrawn for the answer to mean anything — and drawing it here is what
  // lets the sidebar show the cycle to come rather than a guess at it.
  turnState.cycleOrder = await resolveCycleOrder(
    repos,
    { id: chatId, participants: chat.participants },
    charactersMap,
    turnState,
  );

  // The queue is read last, and written with nothing between: a chain running
  // meanwhile takes characters off it as they speak.
  const queueNow = (await repos.chats.findById(chatId))?.turnQueue ?? chat.turnQueue;
  turnState = changeQueue({ ...turnState, queue: parseTurnQueue(queueNow, chat.participants) });
  logger.debug('[Chats v1] Turn action read the queue', { chatId, turnAction, stored: queueNow, queue: turnState.queue });

  const nextSpeakerResult = selectNextSpeaker(chat.participants, charactersMap, turnState, userParticipantId, chat.impersonatingParticipantIds);

  // Persist turn queue and last turn participant for state-modifying actions
  if (turnAction !== 'query') {
    const updatePayload: Record<string, unknown> = {
      turnQueue: JSON.stringify(turnState.queue),
      lastTurnParticipantId: nextSpeakerResult.nextSpeakerId ?? null,
    };
    if (turnAction === 'skipUserTurn' && skipCycleUpdate !== null && skipCycleUpdate !== undefined) {
      updatePayload.spokenThisCycleParticipantIds = skipCycleUpdate;
    }
    if (turnAction === 'skipUserTurn' && skipOrderUpdate !== undefined) {
      // Persist the post-resolve rotation, not the raw consumption: if skipping
      // this seat spent the cycle, `resolveCycleOrder` has already drawn the next
      // one into `turnState.cycleOrder`, and writing the emptied list back over
      // it would throw that draw away.
      updatePayload.cycleOrderParticipantIds = JSON.stringify(turnState.cycleOrder);
    }
    if (!(await repos.chats.update(chatId, updatePayload))) return notFound('Chat');
  }

  // Determine the next speaker's character info
  const nextSpeakerParticipant = nextSpeakerResult.nextSpeakerId
    ? chat.participants.find(p => p.id === nextSpeakerResult.nextSpeakerId)
    : null;
  const nextSpeakerCharacter = nextSpeakerParticipant?.characterId
    ? charactersMap.get(nextSpeakerParticipant.characterId)
    : null;

  const response: Record<string, unknown> = {
    success: true,
    action: turnAction,
    turn: {
      nextSpeakerId: nextSpeakerResult.nextSpeakerId,
      nextSpeakerName: nextSpeakerCharacter
        ? nameInForce(speakerNames, nextSpeakerParticipant?.id) ?? nextSpeakerCharacter.name
        : null,
      nextSpeakerControlledBy: nextSpeakerParticipant?.controlledBy ?? null,
      reason: nextSpeakerResult.reason,
      explanation: getSelectionExplanation(nextSpeakerResult),
      cycleComplete: nextSpeakerResult.cycleComplete,
      isUsersTurn: isUsersTurn(nextSpeakerResult),
    },
    state: {
      queue: turnState.queue,
      cycleOrder: turnState.cycleOrder,
    },
  };

  // Include affected participant info for non-query actions
  if (participantId) {
    const affectedCharacter = chat.participants.find(p => p.id === participantId);
    const affectedCharacterData = affectedCharacter?.characterId
      ? charactersMap.get(affectedCharacter.characterId)
      : null;
    response.participant = {
      id: participantId,
      name: (affectedCharacterData ? nameInForce(speakerNames, participantId) : undefined)
        ?? affectedCharacterData?.name ?? 'Unknown',
      queuePosition: getQueuePosition(turnState, participantId),
    };
  }

  return Response.json(response);
}
