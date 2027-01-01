/**
 * Transcript windows for the extraction passes (memory refactor §3.7).
 *
 * One renderer per window shape, one speaker map, one truncation rule:
 *
 *  - **Turn windows** (`self-turn`, `other-turn`) render a `TurnTranscript`
 *    (`buildTurnTranscript`) through {@link renderTurnContext}.
 *  - **Stretch windows** (`other-fold`, `episode-fold`) render a run of chat
 *    messages through {@link renderStretch}: speaker-labelled by the shared
 *    resolver (`lib/chat/speaker-names.ts`), dated, each message cut at
 *    {@link STRETCH_MESSAGE_CHAR_CAP} characters.
 *
 * And the fold rules both stretch passes share:
 *
 * - **Eligibility.** Only a spoken USER/ASSISTANT line from a seat, with text,
 *   is read. Staff whispers, tool rows and empty messages are not, and neither is
 *   a line that drew on a file closed to embedding: nobody remembers it.
 * - **Cursor.** A pass reads the messages strictly after its own cursor
 *   through the end of the window it was handed, ordered by the chat's own
 *   message order (`foldPassRange`) — so a stretch an earlier run lost to a
 *   timeout is read before the window, never jumped. When a cursor's message
 *   is deleted or regenerated the cursor is moved, or cleared if nothing before
 *   it stays (#1122); one that names a message no longer in the chat all the
 *   same is treated as absent.
 * - **Slicing.** A window wider than the pass's prompt bound is processed in
 *   consecutive slices, oldest first, and the cursor advances only past a
 *   slice that was read (bugs 206, 207). Nothing is marked covered unread.
 *
 * @module memory/extraction/window
 */

import { truncateText } from '@/lib/utils/truncate-text'
import type { ChatMetadata, ChatParticipantBase, MessageEvent } from '@/lib/schemas/types'
import { opensTurn, type TurnTranscript } from '@/lib/services/chat-message/turn-transcript'
import { speakerLabel, type SpeakerNames } from '@/lib/chat/speaker-names'
import { framedEstablishedFactBody, isEstablishedFact } from '@/lib/chat/established-fact'
import { formatNameWithPronouns } from '../format-utils'
import { filterMessagesByHistoryAccess, filterWhisperMessages, lateJoinCutFor } from '@/lib/chat/context/message-attribution'
import { drewOnClosedFile, hasWhisperTargets, isLeftOutOfRoomText } from '@/lib/schemas/chat.types'
import { logger } from '@/lib/logger'

// ============================================================================
// Window shapes
// ============================================================================

/** One message of a stretch, speaker-labelled and dated. */
export interface StretchMessage {
  speaker: string
  content: string
  createdAt: string | null
}

/** What a pass reads: one closed turn, or a stretch of conversation. */
export type TranscriptWindow =
  | {
      kind: 'turn'
      transcript: TurnTranscript
      /** The turn's wall clock: the newest stamped message, else now. */
      nowIso: string
    }
  | {
      kind: 'stretch'
      /** The eligible messages, chronological. */
      messages: MessageEvent[]
      rendered: StretchMessage[]
      /** The newest stamped message of the stretch (the clock the model is shown), else now. */
      nowIso: string
      /** The oldest stamped message of the stretch, else `nowIso`. */
      startIso: string
      /** The message the pass's cursor may advance to once this stretch is read. */
      coverThroughMessageId: string | null
    }

export type StretchWindow = Extract<TranscriptWindow, { kind: 'stretch' }>

/** One message is cut at this many characters inside a stretch. */
export const STRETCH_MESSAGE_CHAR_CAP = 1500

/** The first of `isos` that parses as a time, else null — an empty or malformed stamp falls through. */
export function firstValidIso(...isos: ReadonlyArray<string | null | undefined>): string | null {
  return isos.find((iso): iso is string => !!iso && Number.isFinite(Date.parse(iso))) ?? null
}

/** A stretch window over `messages` (already eligible), labelled with `speakerNames`. */
export function stretchWindow(
  messages: MessageEvent[],
  speakerNames: SpeakerNames,
  coverThroughMessageId: string | null,
  nowMs: number = Date.now(),
): StretchWindow {
  const lastStamped = [...messages].reverse().find(m => m.createdAt)
  const firstStamped = messages.find(m => m.createdAt)
  const nowIso = lastStamped?.createdAt ?? new Date(nowMs).toISOString()
  return {
    kind: 'stretch',
    messages,
    rendered: messages.map(m => ({
      speaker: speakerLabel(m, speakerNames),
      // A seat line posted as established fact is framed, here as in history.
      content: framedEstablishedFactBody(m, 'plain') ?? m.content ?? '',
      createdAt: m.createdAt ?? null,
    })),
    nowIso,
    startIso: firstStamped?.createdAt ?? nowIso,
    coverThroughMessageId,
  }
}

/** The stretch cut to the `kept` messages, `rendered` kept in step. */
function narrowStretch(window: StretchWindow, kept: ReadonlyArray<MessageEvent>): StretchWindow {
  if (kept.length === window.messages.length) return window
  const keep = new Set(kept.map(m => m.id))
  const messages: MessageEvent[] = []
  const rendered: StretchMessage[] = []
  window.messages.forEach((m, i) => {
    if (!keep.has(m.id)) return
    messages.push(m)
    rendered.push(window.rendered[i])
  })
  return { ...window, messages, rendered }
}

// ============================================================================
// Where the chat begins for a character (#1103)
//
// A character added, or brought back, without "Include chat history in
// context" knows nothing of what was said before then, so no pass may read
// those lines to it. The cut is `lateJoinCutFor` and the filter
// `filterMessagesByHistoryAccess`, the rule every other reader uses.
// ============================================================================

/** What of an extraction context the question needs. */
export interface HistoryCutSource {
  chat: Pick<ChatMetadata, 'id' | 'participants'>
  /** The chat's whole transcript, the Host's rows included, oldest first. */
  messages(): Promise<MessageEvent[]>
}

/**
 * One seat's cut. With `through`, as it stood at that message: what became of
 * the seat afterwards is left out, so a turn it spoke in during an earlier stay
 * is still its own to remember when the chat's turns are read again.
 */
function seatCut(
  chat: HistoryCutSource['chat'],
  seat: ChatParticipantBase,
  messages: readonly MessageEvent[],
  through: string | null,
): string | null {
  const end = through ? messages.findIndex(m => m.id === through) : -1
  if (end === -1) return lateJoinCutFor(chat, seat, messages)
  const events = messages.filter((m, i) => i <= end || m.hostEvent?.participantId !== seat.id)
  const last = events.findLast(m => m.hostEvent?.participantId === seat.id && m.hostEvent.toStatus)
  const status = last?.hostEvent?.toStatus === 'removed' ? 'removed' : 'active'
  return lateJoinCutFor(chat, { ...seat, status }, events)
}

/**
 * The moment the chat begins for a character, or null when it may read all of
 * it (or has no seat here). A character with two seats reads what either seat
 * may, as `summaryReaders` has it. `through`: see {@link seatCut}.
 */
export async function historyCutOf(
  source: HistoryCutSource,
  characterId: string,
  through: string | null = null,
): Promise<string | null> {
  const seats = source.chat.participants.filter(p => p.characterId === characterId)
  if (seats.length === 0 || seats.some(p => p.hasHistoryAccess)) return null
  const messages = await source.messages()
  let earliest: string | null = null
  for (const seat of seats) {
    const cut = seatCut(source.chat, seat, messages, through)
    if (cut === null) return null
    if (earliest === null || Date.parse(cut) < Date.parse(earliest)) earliest = cut
  }
  logger.debug('[Extraction] The character\'s memories begin where its history does', {
    chatId: source.chat.id,
    characterId,
    historyCut: earliest,
    through,
  })
  return earliest
}

/**
 * The messages a cut leaves: `readable` with every established fact, which
 * everyone knows, and `since` with only what was said from the cut on.
 */
export function messagesSinceCut(
  messages: readonly MessageEvent[],
  cut: string | null,
): { readable: MessageEvent[]; since: MessageEvent[] } {
  if (cut === null) return { readable: [...messages], since: [...messages] }
  const rows = messages.map(message => ({ message, createdAt: message.createdAt, isEstablishedFact: isEstablishedFact(message) }))
  return {
    readable: filterMessagesByHistoryAccess(rows, cut).map(r => r.message),
    since: filterMessagesByHistoryAccess(rows.map(r => ({ ...r, isEstablishedFact: false })), cut).map(r => r.message),
  }
}

/**
 * The stretch from a holder's history cut on (`historyCutOf`), every
 * established fact kept (#1103). Null when nothing in it was said since the
 * cut: a fact alone is no stretch to remember. Its clock and its start are its
 * own, so nothing is dated before the holder arrived; the cursor is the whole
 * stretch's. With no cut, or none that falls in the stretch, `window` itself.
 */
export function stretchSinceCut(window: StretchWindow, historyCut: string | null): StretchWindow | null {
  if (historyCut === null) return window
  const { readable, since } = messagesSinceCut(window.messages, historyCut)
  if (since.length === window.messages.length) return window
  if (since.length === 0) return null
  const stamped = since.filter(m => m.createdAt)
  return {
    ...narrowStretch(window, readable),
    nowIso: stamped[stamped.length - 1]?.createdAt ?? window.nowIso,
    startIso: stamped[0]?.createdAt ?? window.startIso,
  }
}

/**
 * The stretch as one seat heard it: a whisper that seat neither sent nor
 * received is left out (`filterWhisperMessages`, the one visibility rule), and
 * so is what was said before the seat's history begins
 * ({@link stretchSinceCut}; null when that leaves nothing). A holder with no
 * seat hears only the room. Whispers left out do not move the clock.
 */
export function stretchHeardBy(
  window: StretchWindow,
  seatId: string | null,
  historyCut: string | null,
): StretchWindow | null {
  return stretchSinceCut(narrowStretch(window, filterWhisperMessages(window.messages.filter(m => !drewOnClosedFile(m)), seatId ?? '')), historyCut)
}

/**
 * The stretch as the whole room heard it, with every whisper left out (and what
 * `isLeftOutOfRoomText` leaves out beside it) — for
 * a call whose result several holders share (the episode pass, which then cuts
 * it to each holder's history with {@link stretchSinceCut}).
 */
export function stretchHeardByRoom(window: StretchWindow): StretchWindow {
  return narrowStretch(window, window.messages.filter(m => !isLeftOutOfRoomText(m)))
}

/** A turn window over a built transcript. */
export function turnWindow(transcript: TurnTranscript, nowMs: number = Date.now()): TranscriptWindow {
  return { kind: 'turn', transcript, nowIso: transcript.turnTimestamp ?? new Date(nowMs).toISOString() }
}

/** `[2026-07-14 09:30] Amy: …` — one line per message, the one stretch rendering. */
export function renderStretch(messages: ReadonlyArray<StretchMessage>): string {
  return messages
    .map(m => {
      const stamp = m.createdAt ? `[${m.createdAt.slice(0, 16).replace('T', ' ')}] ` : ''
      const content = truncateText(m.content, STRETCH_MESSAGE_CHAR_CAP)
      return `${stamp}${m.speaker}: ${content}`
    })
    .join('\n\n')
}

// ============================================================================
// Turn rendering
// ============================================================================

/** The transcript heading when the turn carries a human line (spec §8.2). */
export const ORDERED_TURN_TRANSCRIPT_HEADING =
  "TURN TRANSCRIPT (in the order spoken — the USER's lines came first; nothing the USER says here answers anything a character says below it):"

/**
 * The heading over a turn's already-extracted lines (bug 245): they explain
 * what the new lines answer, but every memory they hold has been formed.
 */
export const PRIOR_TURN_CONTEXT_HEADING =
  'EARLIER IN THIS TURN (already noted — context only; form no memory from these lines, only from the TURN TRANSCRIPT below):'

/**
 * Render the participant roster + joined transcript for inclusion in
 * extraction prompts. Single shared formatter so the user-pass, self-pass
 * and inter-character-pass all see byte-identical input prefixes.
 */
export function renderTurnContext(transcript: TurnTranscript): string {
  // A user-controlled character now arrives as a slice (built from the turn
  // opener). It is the human participant *and* a memory-forming character, so
  // we list it on the USER line and render its lines once in the body labeled
  // "(the user-controlled character)" — never under the AI-character roster and
  // never duplicated as a standalone opener. AI slices keep their existing
  // labeling, so a turn with no user-controlled slice renders byte-identically
  // to before.
  // The roster names everyone who spoke in the turn, already-covered lines
  // included: an earlier speaker still observes what was said after them.
  const priorSlices = transcript.priorSlices ?? []
  const allSlices = [...priorSlices, ...transcript.characterSlices]
  const seenSpeakers = new Set<string>()
  const rosterSlices = allSlices.filter(s => {
    const key = `${s.isUserControlled ? 'user' : 'ai'}:${s.characterId}`
    if (seenSpeakers.has(key)) return false
    seenSpeakers.add(key)
    return true
  })
  const aiSlices = rosterSlices.filter(s => !s.isUserControlled)
  const userSlices = rosterSlices.filter(s => s.isUserControlled)
  const hasUserSlice = userSlices.length > 0

  const roster: string[] = ['PARTICIPANTS IN THIS TURN:']
  const userDisplayName = transcript.userCharacterName ?? userSlices[0]?.characterName ?? null
  if (userDisplayName) {
    roster.push(`- USER: ${userDisplayName} (the human participant)`)
  } else if (transcript.userMessage !== null) {
    roster.push('- USER: The human participant')
  }

  if (aiSlices.length === 1) {
    const slice = aiSlices[0]
    roster.push(
      `- CHARACTER: ${formatNameWithPronouns(slice.characterName, slice.characterPronouns ?? null)} (an AI character)`
    )
  } else if (aiSlices.length > 1) {
    roster.push('- CHARACTERS (AI characters in this chat):')
    for (const slice of aiSlices) {
      roster.push(
        `  * ${formatNameWithPronouns(slice.characterName, slice.characterPronouns ?? null)}`
      )
    }
  }

  const transcriptSections: string[] = []
  // Render the standalone opener only when no user slice carries it — i.e. a
  // plain human with no character. When a user slice exists, its body line
  // below is the single rendering of that text.
  if (transcript.userMessage !== null && !hasUserSlice) {
    const userLabel = transcript.userCharacterName
      ? `${transcript.userCharacterName} (the user)`
      : 'The user'
    transcriptSections.push(`${userLabel} says:\n"${transcript.userMessage}"`)
  }
  const renderSlice = (slice: TurnTranscript['characterSlices'][number]) => {
    const role = slice.isUserControlled ? 'the user-controlled character' : 'the character'
    const characterLabel = `${formatNameWithPronouns(slice.characterName, slice.characterPronouns ?? null)} (${role})`
    return `${characterLabel} says:\n"${slice.text}"`
  }
  for (const slice of transcript.characterSlices) transcriptSections.push(renderSlice(slice))

  // By construction the human's line opens the turn and the next human line
  // is not in it, so nothing the human says here answers a character below.
  // Saying so is what keeps the extractor from manufacturing assent. A turn
  // with no human line keeps the plain heading, byte-identical to before.
  const heading = transcript.userMessage !== null || hasUserSlice
    ? ORDERED_TURN_TRANSCRIPT_HEADING
    : 'TURN TRANSCRIPT:'

  // Lines an earlier extraction already covered (bug 245): context for what
  // follows, never material. Absent, the output is byte-identical to before.
  const earlier = priorSlices.length > 0
    ? `${PRIOR_TURN_CONTEXT_HEADING}

${priorSlices.map(renderSlice).join('\n\n')}

`
    : ''

  return `${roster.join('\n')}

${earlier}${heading}

${transcriptSections.join('\n\n')}`
}

// ============================================================================
// Fold rules
// ============================================================================

/**
 * A message that carries conversation to remember: a spoken USER/ASSISTANT line from a
 * seat, not staff or tool output, and not one that drew on a file closed to embedding.
 */
export function isFoldEligibleMessage(m: MessageEvent): boolean {
  if (m.type !== 'message') return false
  if (m.role !== 'USER' && m.role !== 'ASSISTANT') return false
  if (m.systemSender) return false
  if (!m.participantId) return false
  if (drewOnClosedFile(m)) return false
  return typeof m.content === 'string' && m.content.trim().length > 0
}

/**
 * Messages strictly after the cursor. A cursor that names a message no
 * longer in the chat is treated as absent, and the whole chat is read again:
 * better that once than to go blind forever. It is the last resort: deleting
 * or regenerating a message moves the cursors that name it (#1122), so only one
 * lost before that was so, or brought in by a bundle, still names none.
 */
export function messagesPastCursor<T extends { id: string }>(
  allMessages: ReadonlyArray<T>,
  cursorMessageId: string | null | undefined,
): T[] {
  if (!cursorMessageId) return [...allMessages]
  const idx = allMessages.findIndex(m => m.id === cursorMessageId)
  if (idx === -1) return [...allMessages]
  return allMessages.slice(idx + 1)
}

/**
 * Cut a window (any subset of the chat's messages) to what lies strictly after
 * the cursor, using `allMessages` (the chat's messages, chronological) for
 * order. Returns the window unchanged when there is no cursor or the
 * cursor names a message the chat no longer has.
 */
export function windowPastCursor<T extends { id: string }>(
  window: ReadonlyArray<T>,
  allMessages: ReadonlyArray<{ id: string }>,
  cursorMessageId: string | null | undefined,
): { window: T[]; applied: boolean } {
  if (!cursorMessageId) return { window: [...window], applied: false }
  const cursorIdx = allMessages.findIndex(m => m.id === cursorMessageId)
  if (cursorIdx === -1) return { window: [...window], applied: false }
  const order = new Map(allMessages.map((m, i) => [m.id, i]))
  return {
    window: window.filter(m => (order.get(m.id) ?? Infinity) > cursorIdx),
    applied: true,
  }
}

/** One slice of a fold window, and the message the cursor may advance to once it is read. */
export interface FoldWindowSlice<T> {
  messages: T[]
  coverThroughMessageId: string | null
}

/**
 * Split eligible messages into consecutive slices of at most `maxPerSlice`,
 * oldest first. Every slice but the last covers through its own last message;
 * the last covers through `finalCoverThroughId` (the end of the untrimmed
 * window, which may be an ineligible row) when given. Messages between two
 * slices are ineligible by construction, so covering through a slice's last
 * eligible message skips nothing a pass would have read.
 */
export function sliceFoldWindow<T extends { id: string }>(
  eligible: ReadonlyArray<T>,
  maxPerSlice: number,
  finalCoverThroughId: string | null,
): Array<FoldWindowSlice<T>> {
  const size = Math.max(1, Math.floor(maxPerSlice))
  const slices: Array<FoldWindowSlice<T>> = []
  for (let start = 0; start < eligible.length; start += size) {
    const messages = eligible.slice(start, start + size)
    const isLast = start + size >= eligible.length
    slices.push({
      messages,
      coverThroughMessageId: isLast
        ? (finalCoverThroughId ?? messages[messages.length - 1]?.id ?? null)
        : (messages[messages.length - 1]?.id ?? null),
    })
  }
  return slices
}

/**
 * A slice as two, for one whose answer could not be read whole: parted at the
 * start of the turn nearest its middle, so that no line loses the line it
 * answers. Without a user's line in it, as in a room of characters, every line
 * is a turn. Null when the slice is a single turn.
 */
export function halveFoldSlice(slice: FoldWindowSlice<MessageEvent>): [FoldWindowSlice<MessageEvent>, FoldWindowSlice<MessageEvent>] | null {
  const { messages } = slice
  const everyLine = !messages.some(opensTurn)
  const middle = messages.length / 2
  let at = 0
  for (let i = 1; i < messages.length; i++) {
    if (!everyLine && !opensTurn(messages[i])) continue
    if (at === 0 || Math.abs(i - middle) < Math.abs(at - middle)) at = i
  }
  if (at === 0) return null
  return [
    { messages: messages.slice(0, at), coverThroughMessageId: messages[at - 1].id },
    { messages: messages.slice(at), coverThroughMessageId: slice.coverThroughMessageId },
  ]
}

/** What a fold pass should read this run: everything past its cursor through the end of the window it was handed. */
export interface FoldPassRange<T> {
  messages: T[]
  /** True when the cursor shaped the range (it named a message still in the chat). */
  applied: boolean
  /** Messages in the range that were not in the window handed over — an unread stretch the pass is catching up on. */
  gap: number
}

/**
 * The stretch a fold-grain pass reads: the messages strictly after its
 * cursor, through the last message of the window it was handed, in the
 * chat's own order. A pass never reads only the window, because the window is
 * the *fold's* — a slice the pass lost to a timeout lies before it, and reading
 * the window alone would carry the cursor over that slice for good. Without
 * a cursor (or with one naming a vanished message) the window is the range,
 * as before: a pass that has never run does not backfill all history on the
 * fold path.
 */
export function foldPassRange<T extends { id: string }>(
  window: ReadonlyArray<T>,
  allMessages: ReadonlyArray<T>,
  cursorMessageId: string | null | undefined,
): FoldPassRange<T> {
  if (window.length === 0 || !cursorMessageId) return { messages: [...window], applied: false, gap: 0 }
  const cursorIdx = allMessages.findIndex(m => m.id === cursorMessageId)
  if (cursorIdx === -1) return { messages: [...window], applied: false, gap: 0 }
  const lastId = window[window.length - 1].id
  const endIdx = allMessages.findIndex(m => m.id === lastId)
  if (endIdx === -1) {
    // The window's end is not in the transcript we were given; fall back to cutting the window itself.
    const cut = windowPastCursor(window, allMessages, cursorMessageId)
    return { messages: cut.window, applied: cut.applied, gap: 0 }
  }
  if (endIdx <= cursorIdx) return { messages: [], applied: true, gap: 0 }
  const messages = allMessages.slice(cursorIdx + 1, endIdx + 1)
  const inWindow = new Set(window.map(m => m.id))
  const gap = messages.reduce((n, m) => (inWindow.has(m.id) ? n : n + 1), 0)
  return { messages, applied: true, gap }
}

// ============================================================================
// Who heard what (scene closes)
// ============================================================================

/** A seat as the presence walk needs it. */
export interface PresenceSeat {
  id: string
  characterId: string | null | undefined
  createdAt?: string | null
}

/** Whether a Host row moves a seat in or out of the room, and which way. */
function presenceChange(m: MessageEvent): { participantId: string; present: boolean } | null {
  if (m.type !== 'message' || m.systemSender !== 'host') return null
  const participantId = m.hostEvent?.participantId
  if (!participantId) return null
  if (m.systemKind === 'add') return { participantId, present: true }
  if (m.systemKind === 'remove') return { participantId, present: false }
  if (m.systemKind === 'status-change' && m.hostEvent?.toStatus) {
    const to = m.hostEvent.toStatus
    return { participantId, present: to === 'active' || to === 'silent' }
  }
  return null
}

/**
 * Who heard each message of a chat, by seat id: the seats present when it
 * was spoken (rebuilt from the Host's arrival, departure and status rows),
 * narrowed by the whisper rule — a whisper is heard by its sender and its
 * targets only. A seat with no Host row is present from its own creation; a
 * seat whose first Host row is an arrival is absent before it.
 *
 * `messages` is the chat's whole transcript, chronological. The answer has an
 * entry for every message.
 */
export function heardByEachMessage(
  messages: readonly MessageEvent[],
  seats: readonly PresenceSeat[],
): Map<string, Set<string>> {
  const firstChange = new Map<string, boolean>()
  for (const m of messages) {
    const change = presenceChange(m)
    if (change && !firstChange.has(change.participantId)) firstChange.set(change.participantId, change.present)
  }
  const present = new Map<string, boolean>()
  for (const seat of seats) {
    // A seat whose first Host row is an arrival was not there before it.
    present.set(seat.id, firstChange.get(seat.id) !== true)
  }
  const created = new Map(seats.map(s => [s.id, s.createdAt ? Date.parse(s.createdAt) : NaN]))

  const heard = new Map<string, Set<string>>()
  for (const m of messages) {
    const change = presenceChange(m)
    if (change) present.set(change.participantId, change.present)
    const at = m.createdAt ? Date.parse(m.createdAt) : NaN
    const listeners = new Set<string>()
    for (const seat of seats) {
      if (!present.get(seat.id)) continue
      const since = created.get(seat.id)
      if (Number.isFinite(since) && Number.isFinite(at) && (since as number) > at) continue
      if (hasWhisperTargets(m) && m.participantId !== seat.id && !(m.targetParticipantIds ?? []).includes(seat.id)) continue
      listeners.add(seat.id)
    }
    // The speaker always hears their own line.
    if (m.participantId) listeners.add(m.participantId)
    heard.set(m.id, listeners)
  }
  return heard
}

/**
 * The witnesses of a range of messages: the characters whose seats heard at
 * least one message in it. Worked out by code, never by a model.
 */
export function witnessesOfRange(
  messageIds: readonly string[],
  heard: ReadonlyMap<string, ReadonlySet<string>>,
  seats: readonly PresenceSeat[],
): string[] {
  const seatCharacter = new Map(seats.map(s => [s.id, s.characterId ?? null]))
  const witnesses = new Set<string>()
  for (const id of messageIds) {
    for (const seatId of heard.get(id) ?? []) {
      const characterId = seatCharacter.get(seatId)
      if (characterId) witnesses.add(characterId)
    }
  }
  return [...witnesses]
}
