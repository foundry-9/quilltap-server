/**
 * Continue-in-new-chat ("change of venue") backfill.
 *
 * When the Salon Tool Palette's "Continue Elsewhere" button forks a chat into
 * a fresh one, the create handler runs the normal init prelude (system prompt
 * only) and then calls this module to:
 *
 *   1. Replicate turn state (isPaused, lastTurnParticipantId, activeTypingParticipantId,
 *      allLLMPauseTurnCount, and with the replay turnQueue and the cycle
 *      rotation), with participant IDs remapped by characterId. It goes in
 *      before anything can wait, so that a pause or a turn made while the
 *      lines go in stands. Who plays whom is not replicated: the New Chat
 *      dialog asked, and the new chat's seats are the answer.
 *   2. Post a Host bubble in the new chat linking back to the source chat.
 *   3. Replay the carryover window — the most recent Librarian summary plus
 *      every later message — into the new chat, through the replay door
 *      (`lib/chat/lines/replay-transcript.ts`), with the same remapping. Then
 *      name anyone seated in the source chat who did not come along (bug
 *      171): their own lines are dropped from the replay, but
 *      the rest of the cast's lines to them are not. A travelling seat that
 *      joined the source chat without its history is dated in the new chat at
 *      the first copied row it may read, so the usual history cut keeps the
 *      rest from it (#1025).
 *   4. Post a Host bubble at the tail of the source chat linking to the new
 *      chat.
 *
 * The travelling seats' disguises are carried by `carryDisguises`, which casting
 * calls before it creates the chat; replayed lines keep the names they were spoken under.
 *
 * The create handler then runs the rest of init (Prospero project context,
 * Host scenario announcement, Host adds for additional LLMs, Aurora opening
 * outfit whispers, avatar generation triggers) — but skips the auto-generated
 * first character message, since the conversation is already underway.
 *
 * The event loop gets a turn while the lines go in, so the new chat is read
 * again before it is used after them. One that was deleted meanwhile ends the
 * continuation: nothing more is written for it, or about it in the source chat.
 *
 * Errors during backfill are logged loudly. The Host tail bubble in the
 * source chat is intentionally posted last so we never link to a chat that
 * failed to populate.
 */

import { loadOutwardCast, outwardOf, ROOM_VIEWER } from '@/lib/characters/outward';
import { buildDisguiseLedger, disguiseLedgerRow, nextEntryIndex, type DisguiseLedger } from '@/lib/disguises/ledger';
import type { ChatDisguiseTimelineRow } from '@/lib/schemas/chat-disguise-timeline.types';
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
import { replayWhatLands, type ReplayReport } from '@/lib/chat/lines/replay-transcript';
import { TranscriptInsertError, type TranscriptRotation } from '@/lib/database/repositories/chats-transcript.ops';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { sleep } from '@/lib/utils/sleep';
import { decidingSeatOf, isUserDrivenSeat } from '@/lib/schemas/participant-seats';
import {
  isUserPersonaInRoom,
  resolveUserIdentity,
} from '@/lib/services/chat-message/user-identity-resolver.service';
import { stillThere } from '@/lib/database/repository-errors';

type Repos = RepositoryContainer;

export interface ApplyChatContinuationParams {
  newChatId: string;
  sourceChatId: string;
  /** The source chat's disguises as casting read them ({@link ContinuationSource}). */
  sourceLedger: DisguiseLedger;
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
  /** The new chat is not there any more: nothing further may be done for it. */
  newChatGone: boolean;
}

/** A continuation's source chat as casting read it, before there was a new chat. */
export interface ContinuationSource {
  chat: Pick<ChatMetadata, 'id' | 'participants'>;
  ledger: DisguiseLedger;
}

/**
 * Travelling seats keep their disguises and what they know (D46): the ledger
 * rows come along, participant ids remapped, and a seat left behind drops out
 * of every `knownTo`. Answers the new chat's ledger and writes nothing: casting
 * asks before there is a new chat and creates the chat with these rows, so
 * either all of them are there or there is no chat.
 */
export function carryDisguises(
  source: ContinuationSource,
  newChat: Pick<ChatMetadata, 'id' | 'participants'>,
): DisguiseLedger {
  const newChatId = newChat.id;
  const participantMap = buildParticipantIdMap(source.chat.participants, newChat.participants);
  // An old chat can seat one character twice, and both seats travel as one: the
  // seat that decides comes last, and the other leaves nothing on.
  const decides = new Set(source.chat.participants.flatMap((p) => (p.characterId ? decidingSeatOf(source.chat.participants, p.characterId)?.id ?? [] : [])));
  const now = new Date().toISOString();
  const closings = source.chat.participants.flatMap((p): ChatDisguiseTimelineRow[] => {
    const wearing = participantMap.has(p.id) && !decides.has(p.id) ? source.ledger.currentWearing(p.id) : null;
    if (!wearing) return [];
    const off = disguiseLedgerRow(
      { chatId: newChatId, participantId: p.id, characterId: wearing.characterId, source: 'continuation', effectiveAt: p.removedAt ?? now },
      { kind: 'off', disguiseName: wearing.snapshot.name, announcement: 'none' },
    );
    return [{ ...off, id: randomUUID(), entryIndex: nextEntryIndex(source.ledger.rows, p.id), createdAt: now }];
  });
  const order = (row: ChatDisguiseTimelineRow) => (decides.has(row.participantId) ? 1 : 0);
  const travelling = [...source.ledger.rows.filter((row) => participantMap.has(row.participantId)), ...closings]
    .sort((a, b) => order(a) - order(b));
  const entries = new Map<string, number>();
  const copied = travelling.map((row) => {
    const participantId = participantMap.get(row.participantId)!;
    const entryIndex = entries.get(participantId) ?? 0;
    entries.set(participantId, entryIndex + 1);
    return {
      ...row,
      id: randomUUID(),
      chatId: newChatId,
      participantId,
      entryIndex,
      knownTo: row.knownTo === 'everyone'
        ? ('everyone' as const)
        : row.knownTo.map((id) => participantMap.get(id)).filter((id): id is string => !!id),
      hostMessageId: null,
      // An index into the SOURCE chat's wardrobe history, which does not
      // travel: here it would offer a "Change back" to an unrelated outfit.
      outfitEntryBefore: null,
      source: 'continuation' as const,
    };
  });
  logger.debug('[ChatContinuation] The travelling seats\' disguises are ready to be saved with the chat', { newChatId, rows: copied.length });
  return buildDisguiseLedger(copied);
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
  sourceLedger: DisguiseLedger,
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
  const sourceRoom = await loadOutwardCast(sourceChat, ROOM_VIEWER, { ledger: sourceLedger });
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
    // The copy is the same words: it stays out of embedded text and memories too.
    drewOnClosedFile: source.drewOnClosedFile ?? null,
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
 * The source chat's turn state in the new chat's seats: the turn order, which
 * the replay door writes, and the fields the door has no place for.
 */
function remapTurnState(
  newChat: ChatMetadata,
  sourceChat: ChatMetadata,
  participantMap: Map<string, string>,
): { rotation: TranscriptRotation; state: Partial<ChatMetadata> } {
  const newChatId = newChat.id;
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

  // The voice the operator was writing in comes along only if they play that
  // seat here. The source's taken-over seats never do: copied, a seat the model
  // now plays would be left without anyone to answer for it.
  const speakingAs = newChat.participants.find((seat) => seat.id === remapId(sourceChat.activeTypingParticipantId));
  const keepsVoice = !!speakingAs && isUserDrivenSeat(speakingAs);
  logger.debug('[ChatContinuation] Turn state to replicate', {
    newChatId,
    sourceChatId: sourceChat.id,
    keepsVoice,
    takenOverSeatsLeft: sourceChat.impersonatingParticipantIds?.length ?? 0,
  });

  return {
    rotation: {
      turnQueue: remapJsonIdArray(sourceChat.turnQueue, 'turnQueue'),
      spokenThisCycleParticipantIds: remapJsonIdArray(sourceChat.spokenThisCycleParticipantIds, 'spokenThisCycleParticipantIds'),
      cycleOrderParticipantIds: remapJsonIdArray(sourceChat.cycleOrderParticipantIds, 'cycleOrderParticipantIds'),
    },
    state: {
      isPaused: sourceChat.isPaused ?? false,
      lastTurnParticipantId: remapId(sourceChat.lastTurnParticipantId),
      ...(keepsVoice ? { activeTypingParticipantId: speakingAs.id } : {}),
      allLLMPauseTurnCount: sourceChat.allLLMPauseTurnCount ?? 0,
    },
  };
}

/**
 * The new chat as it is now, or null when it has been deleted. A read that
 * failed is not a deletion: `lastRead` stands then.
 */
async function newChatNow(lastRead: ChatMetadata, repos: Repos): Promise<ChatMetadata | null> {
  try {
    return await withStrictRepositoryFailures(() => repos.chats.findById(lastRead.id));
  } catch (err) {
    logger.warn('[ChatContinuation] The new chat could not be read again; going on with it as it was', {
      newChatId: lastRead.id,
      error: getErrorMessage(err),
    });
    return lastRead;
  }
}

/**
 * Turn-state replication, backfill, and cross-link bubbles. Call this from
 * the create handler after the init prelude and before the scenario-and-staff
 * phase, so the carryover lands between the system prompt and the new
 * chat's Host scenario whisper.
 *
 * @throws when the new chat could not be read, before anything is written, or
 *   when the replay stopped for a reason other than the chat's deletion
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
      newChatGone: false,
    };
  }

  // Strict: only a chat that is not there counts as deleted. A read that failed
  // throws, and casting goes on without the copy.
  const newChat = await withStrictRepositoryFailures(() => repos.chats.findById(newChatId));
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
      newChatGone: true,
    };
  }

  const participantMap = buildParticipantIdMap(sourceChat.participants, newChat.participants);

  // 1. Whose turn it is, before anything here can wait.
  const { rotation, state } = remapTurnState(newChat, sourceChat, participantMap);
  try {
    stillThere(await repos.chats.update(newChatId, state), 'The new chat');
  } catch (err) {
    logger.error('[ChatContinuation] Failed to replicate turn state', {
      newChatId,
      sourceChatId,
      error: getErrorMessage(err),
    });
  }

  // 2. Post the Host link bubble in the new chat first, so the carryover
  //    appears beneath it.
  const linkBubble = await postHostContinuationFromAnnouncement({
    chatId: newChatId,
    sourceChatId,
    sourceTitle: sourceChat.title ?? null,
  });

  // 3. Find the carryover anchor and replay messages.
  const sourceEvents = await repos.chats.getMessages(sourceChatId);
  const messageEvents = sourceEvents.filter((e): e is MessageEvent => e.type === 'message');
  const anchorIndex = findLibrarianSummaryAnchorIndex(messageEvents);
  const hadLibrarianSummary = anchorIndex >= 0;
  const carryover = anchorIndex >= 0 ? messageEvents.slice(anchorIndex) : messageEvents;

  const freshSeatIds = new Set(
    sourceChat.participants.filter((p) => p.status === 'removed').map((p) => p.id),
  );

  // Each copy is dated after the one before it, never in the same millisecond:
  // a seat's history may begin between any two of them. They cannot be dated
  // back from now, because the link and the new seats are older than all of them.
  const firstCopyAt = Math.max(Date.now(), (Date.parse(linkBubble?.createdAt ?? '') || 0) + 1);
  const projected: CopiedRow[] = [];
  for (const source of carryover) {
    const createdAt = new Date(firstCopyAt + projected.length).toISOString();
    const copy = projectMessageForNewChat(source, participantMap, freshSeatIds, createdAt);
    if (copy) projected.push({ source, copy });
  }

  /** Nothing more may be written for the new chat, and the source chat must not link to it. */
  const stoppedBecauseGone = (): ApplyChatContinuationResult => {
    logger.debug('[ChatContinuation] The new chat was deleted while it was being filled; stopping', { newChatId, sourceChatId });
    return { replayedMessageCount: 0, hadLibrarianSummary, postedSourceTailBubble: false, leftBehindCharacterIds: [], newChatGone: true };
  };

  // What could not be copied is left out, and the rest of the chat goes on.
  const notCopied: string[] = [];
  let report: ReplayReport;
  try {
    report = await replayWhatLands(
      repos.chats,
      { id: newChatId, title: newChat.title },
      projected.map((row) => row.copy),
      { dates: { kind: 'now' }, rotation },
      'copy',
      notCopied,
    );
  } catch (err) {
    if (err instanceof TranscriptInsertError && err.chatGone) return stoppedBecauseGone();
    throw err;
  }
  if (notCopied.length > 0) {
    logger.error('[ChatContinuation] Failed to replay all carried messages', {
      newChatId,
      sourceChatId,
      failures: notCopied.length,
      first: notCopied[0],
    });
  }
  const landed = new Set(report.landed);
  const copied = projected.filter((row) => landed.has(row.copy.id));

  const replayedMessageCount = copied.length;
  logger.debug('[ChatContinuation] Carryover replayed', {
    newChatId,
    sourceChatId,
    carriedRows: carryover.length,
    replayedMessageCount,
  });

  // The rows go in faster than one a millisecond, so the last copies are dated
  // ahead of the clock. Let it catch up, so that whatever is posted next sorts
  // below the carryover. The lead is at most a millisecond a row; more means
  // the clock was set back.
  const lead = Date.parse(copied.at(-1)?.copy.createdAt ?? '') - Date.now();
  if (lead >= 0 && lead <= projected.length) await sleep(lead + 2);

  // Everything read of the new chat before the replay may be out of date.
  const filledChat = await newChatNow(newChat, repos);
  if (!filledChat) return stoppedBecauseGone();

  // 3a. What a seat could not read in the source chat, it cannot read here.
  try {
    await carryHistoryCuts(newChatId, sourceChat, messageEvents, copied, participantMap, repos);
  } catch (err) {
    logger.error('[ChatContinuation] Failed to carry the seats\' history cuts; every seat reads the whole carryover', {
      newChatId,
      sourceChatId,
      error: getErrorMessage(err),
    });
  }

  // 3b. Name whoever stayed behind, at the tail of the carryover — the last
  //     word before the new scene, and stamped so the per-turn off-scene scan
  //     does not introduce them again.
  let leftBehindCharacterIds: string[] = [];
  try {
    const leftBehind = await findLeftBehindCharacters(sourceChat, params.sourceLedger, filledChat, params.userId, repos);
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

  // 4. Tail bubble in the source chat — last so we never link to a chat we
  //    failed to populate, or to one that has been deleted.
  const linkedChat = await newChatNow(filledChat, repos);
  if (!linkedChat) return stoppedBecauseGone();
  let postedSourceTailBubble = false;
  try {
    const tail = await postHostContinuationToAnnouncement({
      chatId: sourceChatId,
      newChatId,
      newTitle: linkedChat.title ?? null,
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

  return { replayedMessageCount, hadLibrarianSummary, postedSourceTailBubble, leftBehindCharacterIds, newChatGone: false };
}
