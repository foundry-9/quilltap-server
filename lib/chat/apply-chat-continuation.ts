/**
 * Continue-in-new-chat ("change of venue") backfill.
 *
 * When the Salon Tool Palette's "Continue Elsewhere" button forks a chat into
 * a fresh one, the create handler runs the normal init prelude (system prompt
 * only) and then calls this module to:
 *
 *   1. Post a Host bubble in the new chat linking back to the source chat.
 *   2. Replay the carryover window — the most recent Librarian summary plus
 *      every later message — into the new chat, with participant IDs remapped
 *      by characterId. Then name anyone seated in the source chat who did not
 *      come along (bug 171): their own lines are dropped from the replay, but
 *      the rest of the cast's lines to them are not. A travelling seat that
 *      joined the source chat without its history is dated in the new chat at
 *      the first copied row it may read, so the usual history cut keeps the
 *      rest from it (#1025).
 *   3. Replicate turn state (isPaused, turnQueue, cycle rotation, lastTurnParticipantId,
 *      activeTypingParticipantId, allLLMPauseTurnCount), again with
 *      participant ID remapping. Who plays whom is not replicated: the New
 *      Chat dialog asked, and the new chat's seats are the answer.
 *   4. Post a Host bubble at the tail of the source chat linking to the new
 *      chat.
 *
 * The create handler then runs the rest of init (Prospero project context,
 * Host scenario announcement, Host adds for additional LLMs, Aurora opening
 * outfit whispers, avatar generation triggers) — but skips the auto-generated
 * first character message, since the conversation is already underway.
 *
 * Errors during backfill are logged loudly. The Host tail bubble in the
 * source chat is intentionally posted last so we never link to a chat that
 * failed to populate.
 */

import { loadOutwardCast, outwardOf, ROOM_VIEWER } from '@/lib/characters/outward';
import { randomUUID } from 'node:crypto';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { ChatEvent, ChatMetadata, MessageEvent } from '@/lib/schemas/types';
import {
  postHostContinuationFromAnnouncement,
  postHostContinuationToAnnouncement,
  postHostOffSceneCharactersAnnouncement,
  type OffSceneCharacterCard,
} from '@/lib/services/host-notifications/writer';
import { historyCutFor, lateJoinCutFor } from '@/lib/chat/context/message-attribution';
import { isRunningSummaryRow, summaryReachesPastCut } from '@/lib/chat/context/running-summary';
import { isEstablishedFact } from '@/lib/chat/established-fact';
import { sleep, yieldToEventLoop } from '@/lib/utils/sleep';
import { MESSAGES_PER_TURN } from '@/lib/search-replace/message-plan';
import { isUserDrivenSeat } from '@/lib/schemas/participant-seats';
import {
  isUserPersonaInRoom,
  resolveUserIdentity,
} from '@/lib/services/chat-message/user-identity-resolver.service';

type Repos = RepositoryContainer;

export interface ApplyChatContinuationParams {
  newChatId: string;
  sourceChatId: string;
  userId: string;
  repos: Repos;
}

export interface ApplyChatContinuationResult {
  /** Number of carryover messages successfully written to the new chat. */
  replayedMessageCount: number;
  /** Whether a Librarian summary anchored the carryover window. */
  hadLibrarianSummary: boolean;
  /** Whether the source-chat tail bubble was posted. */
  postedSourceTailBubble: boolean;
  /** Character IDs the Host named as left behind in the source chat. */
  leftBehindCharacterIds: string[];
}

/** Copy the travelling seats' disguise ledger rows into the new chat. Never throws. */
async function copyDisguiseLedger(
  repos: Repos,
  sourceChatId: string,
  newChatId: string,
  participantMap: Map<string, string>,
): Promise<void> {
  try {
    const rows = await repos.disguiseTimeline.findByChatId(sourceChatId);
    const copied = rows
      .filter((row) => participantMap.has(row.participantId))
      .map((row) => ({
        ...row,
        id: randomUUID(),
        chatId: newChatId,
        participantId: participantMap.get(row.participantId)!,
        knownTo: row.knownTo === 'everyone'
          ? ('everyone' as const)
          : row.knownTo.map((id) => participantMap.get(id)).filter((id): id is string => !!id),
        hostMessageId: null,
        // An index into the SOURCE chat's wardrobe history, which does not
        // travel: here it would offer a "Change back" to an unrelated outfit.
        outfitEntryBefore: null,
        source: 'continuation' as const,
      }));
    if (copied.length === 0) return;
    const written = await repos.disguiseTimeline.upsertRows(copied);
    logger.debug('[ChatContinuation] Carried the travelling seats\' disguises', { newChatId, rows: copied.length, written });
  } catch (err) {
    logger.warn('[ChatContinuation] Could not carry disguises; the seats arrive as themselves', {
      newChatId,
      error: getErrorMessage(err),
    });
  }
}

/**
 * Build a map from old participant ID → new participant ID using shared
 * characterId. Old participants whose character isn't in the new chat are
 * absent from the map (their messages will be dropped during replay).
 */
function buildParticipantIdMap(
  sourceParticipants: ChatMetadata['participants'],
  newParticipants: ChatMetadata['participants'],
): Map<string, string> {
  const newByCharacterId = new Map<string, string>();
  for (const p of newParticipants) {
    if (p.characterId) {
      newByCharacterId.set(p.characterId, p.id);
    }
  }
  const map = new Map<string, string>();
  for (const p of sourceParticipants) {
    if (!p.characterId) continue;
    const newId = newByCharacterId.get(p.characterId);
    if (newId) {
      map.set(p.id, newId);
    }
  }
  return map;
}

/**
 * The characters seated in the source chat (any status but `removed`) who
 * are not seated in the new one — the people the carried-over transcript is
 * still talking to. The operator's persona is excluded when it is in the new
 * room anyway, as the unseated voice of the operator's messages; in an
 * autonomous room it is not, and is named like anyone else (bug 172).
 * A character whose vault cannot be read is skipped with a warning: the
 * notice is a courtesy and must never break the continuation.
 */
async function findLeftBehindCharacters(
  sourceChat: ChatMetadata,
  newChat: ChatMetadata,
  userId: string,
  repos: Repos,
): Promise<OffSceneCharacterCard[]> {
  const seatedInNewChat = new Set<string>();
  for (const p of newChat.participants) {
    if (p.characterId) seatedInNewChat.add(p.characterId);
  }

  const leftBehindIds: string[] = [];
  for (const p of sourceChat.participants) {
    if (p.type !== 'CHARACTER' || !p.characterId) continue;
    if (p.status === 'removed') continue;
    if (seatedInNewChat.has(p.characterId)) continue;
    if (!leftBehindIds.includes(p.characterId)) leftBehindIds.push(p.characterId);
  }
  if (leftBehindIds.length === 0) return [];

  const identity = await resolveUserIdentity(repos, userId, newChat);
  const personaId = isUserPersonaInRoom(newChat, identity) ? identity.characterId : undefined;

  // Whoever was left is described as the room knew them.
  const sourceRoom = await loadOutwardCast(sourceChat, ROOM_VIEWER);
  const cards: OffSceneCharacterCard[] = [];
  for (const characterId of leftBehindIds) {
    if (characterId === personaId) {
      logger.debug('[ChatContinuation] Persona stays in the room unseated; not named as left behind', {
        newChatId: newChat.id,
        characterId,
      });
      continue;
    }
    try {
      const c = await repos.characters.findById(characterId);
      if (!c) continue;
      const seen = sourceRoom.seated().find((seat) => seat.participant.characterId === c.id)?.outward;
      cards.push({ id: c.id, outward: seen ?? outwardOf(c, ROOM_VIEWER) });
    } catch (err) {
      logger.warn('[ChatContinuation] Could not load a left-behind character; not naming them', {
        newChatId: newChat.id,
        characterId,
        error: getErrorMessage(err),
      });
    }
  }
  return cards;
}

/**
 * Find the index of the most recent Librarian summary message in the source
 * stream. Returns -1 when no summary has been posted yet (e.g. early chats).
 */
function findLibrarianSummaryAnchorIndex(events: ChatEvent[]): number {
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i];
    if (
      ev.type === 'message' &&
      ev.systemSender === 'librarian' &&
      ev.systemKind === 'summary'
    ) {
      return i;
    }
  }
  return -1;
}

/**
 * Project an old MessageEvent onto a fresh row for the new chat. Strips
 * fields that are bound to the old chat's lifecycle (raw LLM responses,
 * token counts, rendered HTML, recovery markers, summary anchors, etc.) and
 * remaps participant IDs through the supplied map.
 *
 * Returns null when the message has an old participantId that isn't in the
 * map (i.e. its author isn't in the new chat) or when its targetParticipantIds
 * remap leaves it pointed at nobody.
 *
 * `createdAt` is the copy's own date. `freshSeatIds` are the source seats that
 * were removed there and are cast here anew.
 */
function projectMessageForNewChat(
  source: MessageEvent,
  participantMap: Map<string, string>,
  freshSeatIds: ReadonlySet<string>,
  createdAt: string,
): MessageEvent | null {
  // Drop participant-authored messages whose character isn't in the new chat.
  let newParticipantId: string | null | undefined = source.participantId ?? null;
  if (source.participantId) {
    const mapped = participantMap.get(source.participantId);
    if (!mapped) return null;
    newParticipantId = mapped;
  }

  // Remap whisper targets through the same map. Drop unknown IDs. If the
  // original was a whisper but every target is gone, drop the message —
  // there's nobody left to tell.
  let newTargets: string[] | null | undefined = source.targetParticipantIds ?? null;
  if (Array.isArray(source.targetParticipantIds) && source.targetParticipantIds.length > 0) {
    const remapped = source.targetParticipantIds
      .map((oid) => participantMap.get(oid))
      .filter((nid): nid is string => typeof nid === 'string' && nid.length > 0);
    if (remapped.length === 0) return null;
    newTargets = remapped;
  }

  // Remap host event participantId when present (presence transitions).
  let newHostEvent: MessageEvent['hostEvent'] = source.hostEvent ?? null;
  if (source.systemSender === 'host' && source.systemKind === 'user-character') {
    // The source chat's introduction of a played seat is history here, not
    // this chat's: its seat marker is dropped, never remapped, so the new
    // chat's opening still introduces the seat itself (#690).
    newHostEvent = null;
  } else if (source.hostEvent?.participantId && freshSeatIds.has(source.hostEvent.participantId)) {
    // So are the comings and goings of a seat that was removed there: kept as
    // a marker, its old farewell would say the new seat had left this chat.
    newHostEvent = null;
  } else if (source.hostEvent && typeof source.hostEvent === 'object') {
    const remapped: NonNullable<MessageEvent['hostEvent']> = { ...source.hostEvent };
    if (source.hostEvent.participantId) {
      const mappedHostPid = participantMap.get(source.hostEvent.participantId);
      if (!mappedHostPid) {
        // The old presence event referred to a participant who isn't in the
        // new chat. Drop the message rather than dangling.
        return null;
      }
      remapped.participantId = mappedHostPid;
    }
    newHostEvent = remapped;
  }

  return {
    type: 'message',
    id: randomUUID(),
    role: source.role,
    content: source.content,
    attachments: source.attachments ?? [],
    createdAt,
    participantId: newParticipantId,
    swipeGroupId: source.swipeGroupId ?? null,
    swipeIndex: source.swipeIndex ?? null,
    systemSender: source.systemSender ?? null,
    systemKind: source.systemKind ?? null,
    hostEvent: newHostEvent,
    targetParticipantIds: newTargets,
    isSilentMessage: source.isSilentMessage ?? null,
    isEstablishedFact: source.isEstablishedFact ?? null,
    dangerFlags: source.dangerFlags ?? null,
    // Intentionally NOT copied:
    // - rawResponse, tokenCount, promptTokens, completionTokens
    //   (LLM-call telemetry, bound to the old chat's API spend)
    // - debugMemoryLogs, thoughtSignature, recoveryType, renderedHtml
    //   (per-message debug/recovery state that doesn't transfer)
    // - provider, modelName, routeTrail (the new chat may be on a different
    //   connection, and the old turn's call sheet is the old turn's business)
    // - summaryAnchor (compactionGeneration is bogus in the new chat — its
    //   summarisation lifecycle starts fresh)
  };
}

/** A source row and the row it became in the new chat. */
interface CopiedRow {
  source: MessageEvent;
  copy: MessageEvent;
}

/**
 * Carry each travelling seat's history cut into the new chat (#1025).
 *
 * Every copied row is newer than every new seat, so the rule that a seat
 * without the history reads a chat from the time it joined would let all of
 * them through. A seat with a cut in the source chat is therefore dated at the
 * first copied row it may read, or just after the last one when it may read
 * none; whatever reads a seat's cut then works here as in any chat. A seat
 * from which nothing copied is hidden keeps its date.
 *
 * A seat that had the history reads the whole carryover. It is given the
 * access here only when a copied farewell of its own would cut it off.
 *
 * This is the one place a seat's `createdAt` is moved: at casting, before
 * anybody has spoken in the new chat.
 */
async function carryHistoryCuts(
  newChatId: string,
  sourceChat: ChatMetadata,
  sourceRows: MessageEvent[],
  copied: CopiedRow[],
  participantMap: Map<string, string>,
  repos: Repos,
): Promise<void> {
  const last = copied.at(-1);
  if (!last) return;
  const newChat = await repos.chats.findById(newChatId);
  if (!newChat) throw new Error('The new chat could not be read back');

  const copies = copied.map((row) => row.copy);
  const changes = new Map<string, { createdAt: string } | { hasHistoryAccess: true }>();
  for (const seat of sourceChat.participants) {
    const newId = participantMap.get(seat.id);
    const newSeat = newChat.participants.find((p) => p.id === newId);
    // A seat removed there and cast here is a newcomer, who reads everything.
    if (!newSeat || seat.status === 'removed') continue;

    const cut = lateJoinCutFor(sourceChat, seat, sourceRows);
    if (cut === null) {
      if (historyCutFor(newSeat, copies) !== (newSeat.hasHistoryAccess ? null : newSeat.createdAt)) {
        changes.set(newSeat.id, { hasHistoryAccess: true });
      }
      logger.debug('[ChatContinuation] The seat reads the whole carryover', {
        newChatId,
        participantId: newSeat.id,
        grantedAccess: changes.has(newSeat.id),
      });
      continue;
    }

    const cutAt = Date.parse(cut);
    const summaryWithheld = summaryReachesPastCut(sourceRows, cut, sourceChat.summaryAnchorMessageIds ?? []);
    const readable = ({ source }: CopiedRow) =>
      Date.parse(source.createdAt) >= cutAt && !(summaryWithheld && isRunningSummaryRow(source));
    const hiddenRows = copied.filter((row) => !readable(row) && !isEstablishedFact(row.source)).length;
    if (hiddenRows > 0) {
      const createdAt = copied.find(readable)?.copy.createdAt
        ?? new Date(Date.parse(last.copy.createdAt) + 1).toISOString();
      changes.set(newSeat.id, { createdAt });
    }
    logger.debug('[ChatContinuation] The seat has no access to the history; its cut comes along', {
      newChatId,
      participantId: newSeat.id,
      sourceCut: cut,
      summaryWithheld,
      hiddenRows,
      copiedRows: copied.length,
    });
  }
  if (changes.size === 0) return;

  const participants = newChat.participants.map((p) => ({ ...p, ...changes.get(p.id) }));
  if (!(await repos.chats.update(newChatId, { participants }))) {
    throw new Error('The new chat\'s seats could not be written');
  }
}

/**
 * Replicate turn state from source chat to new chat with participant ID
 * remapping. Persists the remapped state via repos.chats.update().
 */
async function replicateTurnState(
  newChatId: string,
  sourceChat: ChatMetadata,
  newSeats: ChatMetadata['participants'],
  participantMap: Map<string, string>,
  repos: Repos,
): Promise<void> {
  const remapId = (oldId: string | null | undefined): string | null => {
    if (!oldId) return null;
    return participantMap.get(oldId) ?? null;
  };

  const remapJsonIdArray = (raw: string | undefined, fieldName: string): string => {
    try {
      const parsed = JSON.parse(raw || '[]');
      if (!Array.isArray(parsed)) return '[]';
      const remapped = parsed
        .map((id) => (typeof id === 'string' ? participantMap.get(id) : undefined))
        .filter((id): id is string => typeof id === 'string' && id.length > 0);
      return JSON.stringify(remapped);
    } catch (err) {
      logger.warn(`[ChatContinuation] Failed to parse source ${fieldName}, defaulting to empty`, {
        sourceChatId: sourceChat.id,
        newChatId,
        error: getErrorMessage(err),
      });
      return '[]';
    }
  };

  const newTurnQueue = remapJsonIdArray(sourceChat.turnQueue, 'turnQueue');
  const newSpokenThisCycle = remapJsonIdArray(
    sourceChat.spokenThisCycleParticipantIds,
    'spokenThisCycleParticipantIds',
  );
  const newCycleOrder = remapJsonIdArray(
    sourceChat.cycleOrderParticipantIds,
    'cycleOrderParticipantIds',
  );

  // The voice the operator was writing in comes along only if they play that
  // seat here. The source's taken-over seats never do: copied, a seat the model
  // now plays would be left without anyone to answer for it.
  const speakingAs = newSeats.find((seat) => seat.id === remapId(sourceChat.activeTypingParticipantId));
  const keepsVoice = !!speakingAs && isUserDrivenSeat(speakingAs);
  logger.debug('[ChatContinuation] Turn state replicated', {
    newChatId,
    sourceChatId: sourceChat.id,
    keepsVoice,
    takenOverSeatsLeft: sourceChat.impersonatingParticipantIds?.length ?? 0,
  });

  const update: Partial<ChatMetadata> = {
    isPaused: sourceChat.isPaused ?? false,
    lastTurnParticipantId: remapId(sourceChat.lastTurnParticipantId),
    ...(keepsVoice ? { activeTypingParticipantId: speakingAs.id } : {}),
    allLLMPauseTurnCount: sourceChat.allLLMPauseTurnCount ?? 0,
    turnQueue: newTurnQueue,
    spokenThisCycleParticipantIds: newSpokenThisCycle,
    cycleOrderParticipantIds: newCycleOrder,
  };

  await repos.chats.update(newChatId, update);
}

/**
 * Backfill, turn-state replication, and cross-link bubbles. Call this from
 * the create handler after the init prelude and before the scenario-and-staff
 * phase, so the carryover lands between the system prompt and the new
 * chat's Host scenario whisper.
 */
export async function applyChatContinuation(
  params: ApplyChatContinuationParams,
): Promise<ApplyChatContinuationResult> {
  const { newChatId, sourceChatId, repos } = params;

  const sourceChat = await repos.chats.findById(sourceChatId);
  if (!sourceChat) {
    logger.warn('[ChatContinuation] Source chat not found, skipping continuation', {
      newChatId,
      sourceChatId,
    });
    return {
      replayedMessageCount: 0,
      hadLibrarianSummary: false,
      postedSourceTailBubble: false,
      leftBehindCharacterIds: [],
    };
  }

  const newChat = await repos.chats.findById(newChatId);
  if (!newChat) {
    logger.error('[ChatContinuation] New chat not found, aborting continuation', {
      newChatId,
      sourceChatId,
    });
    return {
      replayedMessageCount: 0,
      hadLibrarianSummary: false,
      postedSourceTailBubble: false,
      leftBehindCharacterIds: [],
    };
  }

  const participantMap = buildParticipantIdMap(sourceChat.participants, newChat.participants);

  // Travelling seats keep their disguises and what they know (D46): the
  // ledger rows come along, participant ids remapped, and a seat left behind
  // drops out of every `knownTo`. Replayed lines keep their names.
  await copyDisguiseLedger(repos, sourceChatId, newChatId, participantMap);

  // 1. Post the Host link bubble in the new chat first, so the carryover
  //    appears beneath it.
  const linkBubble = await postHostContinuationFromAnnouncement({
    chatId: newChatId,
    sourceChatId,
    sourceTitle: sourceChat.title ?? null,
  });

  // 2. Find the carryover anchor and replay messages.
  const sourceEvents = await repos.chats.getMessages(sourceChatId);
  const messageEvents = sourceEvents.filter((e): e is MessageEvent => e.type === 'message');
  const anchorIndex = findLibrarianSummaryAnchorIndex(messageEvents);
  const hadLibrarianSummary = anchorIndex >= 0;
  const carryover = anchorIndex >= 0 ? messageEvents.slice(anchorIndex) : messageEvents;

  const freshSeatIds = new Set(
    sourceChat.participants.filter((p) => p.status === 'removed').map((p) => p.id),
  );

  // Each copy is dated after the one before it, never in the same millisecond:
  // a seat's history may begin between any two of them.
  let lastCopyAt = Date.parse(linkBubble?.createdAt ?? '') || 0;
  const copied: CopiedRow[] = [];
  for (const [index, source] of carryover.entries()) {
    // Taken before the copy is dated: a line can be posted during it, and the
    // copy must not be dated before that line.
    if (index > 0 && index % MESSAGES_PER_TURN === 0) await yieldToEventLoop();
    const copyAt = Math.max(Date.now(), lastCopyAt + 1);
    const projected = projectMessageForNewChat(source, participantMap, freshSeatIds, new Date(copyAt).toISOString());
    if (!projected) continue;
    try {
      await repos.chats.addMessage(newChatId, projected);
      lastCopyAt = copyAt;
      copied.push({ source, copy: projected });
    } catch (err) {
      logger.error('[ChatContinuation] Failed to replay carried message', {
        newChatId,
        sourceChatId,
        sourceMessageId: source.id,
        error: getErrorMessage(err),
      });
    }
  }

  const replayedMessageCount = copied.length;
  logger.debug('[ChatContinuation] Carryover replayed', {
    newChatId,
    sourceChatId,
    carriedRows: carryover.length,
    replayedMessageCount,
  });

  // Fast writes can date the last copies a little ahead of the clock. Let it
  // catch up, so that whatever is posted next sorts below the carryover.
  // The lead is at most a millisecond a row; more means the clock was set back.
  const lead = lastCopyAt - Date.now();
  if (lead >= 0 && lead <= copied.length) await sleep(lead + 2);

  // 2a. What a seat could not read in the source chat, it cannot read here.
  try {
    await carryHistoryCuts(newChatId, sourceChat, messageEvents, copied, participantMap, repos);
  } catch (err) {
    logger.error('[ChatContinuation] Failed to carry the seats\' history cuts; every seat reads the whole carryover', {
      newChatId,
      sourceChatId,
      error: getErrorMessage(err),
    });
  }

  // 2b. Name whoever stayed behind, at the tail of the carryover — the last
  //     word before the new scene, and stamped so the per-turn off-scene scan
  //     does not introduce them again.
  let leftBehindCharacterIds: string[] = [];
  try {
    const leftBehind = await findLeftBehindCharacters(sourceChat, newChat, params.userId, repos);
    if (leftBehind.length > 0) {
      const notice = await postHostOffSceneCharactersAnnouncement({
        chatId: newChatId,
        characters: leftBehind,
        reason: 'left-behind',
      });
      if (notice) leftBehindCharacterIds = leftBehind.map((c) => c.id);
    }
    logger.debug('[ChatContinuation] Left-behind check complete', {
      newChatId,
      sourceChatId,
      leftBehindCharacterIds,
    });
  } catch (err) {
    logger.error('[ChatContinuation] Failed to name left-behind characters', {
      newChatId,
      sourceChatId,
      error: getErrorMessage(err),
    });
  }

  // 3. Replicate turn state.
  try {
    await replicateTurnState(newChatId, sourceChat, newChat.participants, participantMap, repos);
  } catch (err) {
    logger.error('[ChatContinuation] Failed to replicate turn state', {
      newChatId,
      sourceChatId,
      error: getErrorMessage(err),
    });
  }

  // 4. Tail bubble in the source chat — last so we never link to a chat we
  //    failed to populate.
  let postedSourceTailBubble = false;
  try {
    const tail = await postHostContinuationToAnnouncement({
      chatId: sourceChatId,
      newChatId,
      newTitle: newChat.title ?? null,
    });
    postedSourceTailBubble = tail !== null;
  } catch (err) {
    logger.error('[ChatContinuation] Failed to post source-chat tail bubble', {
      newChatId,
      sourceChatId,
      error: getErrorMessage(err),
    });
  }

  logger.info('[ChatContinuation] Continuation complete', {
    newChatId,
    sourceChatId,
    replayedMessageCount,
    hadLibrarianSummary,
    postedSourceTailBubble,
    leftBehindCharacterIds,
  });

  return { replayedMessageCount, hadLibrarianSummary, postedSourceTailBubble, leftBehindCharacterIds };
}
