/**
 * Turn Transcript Builder
 *
 * Per-turn memory extraction: instead of running extraction once per
 * assistant message (with each pass seeing only its own slice), we wait
 * until the turn closes and run extraction once against a joined transcript
 * of the whole turn — the user message that opened it plus every character
 * response that followed, keyed by character.
 *
 * "Turn opener" is the most recent non-system USER message. The turn closes
 * when control returns to the user (turnInfo.isUsersTurn === true on the
 * last finalizer of the turn).
 */

import type { Character, ChatEvent, ChatParticipantBase, MessageEvent } from '@/lib/schemas/types'
import { drewOnClosedFile } from '@/lib/schemas/chat.types'
import { isAllLLMChat } from '@/lib/chat/turn-manager'
import type { Pronouns } from '@/lib/schemas/character.types'
import { frameEstablishedFact, isEstablishedFact } from '@/lib/chat/established-fact'
import { withoutSupersededSwipes } from '@/lib/chat/swipe-variants'
import { isSaveNote } from '@/lib/services/librarian-notifications/save-note'
import { filterMessagesByHistoryAccess, filterWhisperMessages } from '@/lib/chat/context/message-attribution'

/**
 * One message's share of a slice, with its audience: who said it and, for a
 * whisper, who it was said to. Read by {@link transcriptVisibleTo} so a
 * whisper reaches only the memories of those who heard it.
 */
export interface TurnSlicePart {
  messageId: string
  text: string
  participantId: string | null
  /** A whisper's recipients; null or empty is the whole room. */
  targetParticipantIds: string[] | null
  createdAt: string | null
  /** An established fact, which a character knows even from before it joined. */
  isEstablishedFact?: boolean
}

export interface TurnCharacterSlice {
  characterId: string
  characterName: string
  characterPronouns?: Pronouns | null
  /** Joined text from every assistant message this character contributed during the turn, in chronological order. */
  text: string
  /** Every assistant message ID that contributed to this slice. */
  contributingMessageIds: string[]
  /**
   * `createdAt` of the slice's most recent contributing message — the
   * wall-clock anchor used to stamp `occurredAt` on memories derived from
   * this slice (episodic spine). Null when the source event carried no
   * timestamp.
   */
  lastMessageCreatedAt?: string | null
  /**
   * True when this slice's text was authored by the human driving a
   * user-controlled character (role: 'USER'), not by an LLM. Such a slice is
   * built from the turn opener so the user-controlled character forms its own
   * SELF and OTHER memories from the turns the human plays it.
   */
  isUserControlled?: boolean
  /**
   * The messages the slice joins, with their audiences. Absent on a slice
   * built by hand (tests, Carina), which is read as said to the whole room.
   */
  parts?: TurnSlicePart[]
}

export interface TurnTranscript {
  /** ID of the USER message that opened the turn, or null for greeting/continue turns with no fresh user input. */
  turnOpenerMessageId: string | null
  /** Verbatim user-message text, or null when the turn has no user opener or its opener is files with no words. */
  userMessage: string | null
  /**
   * The opener's audience and time: a holder outside a whisper, or whose
   * history begins after it, does not read `userMessage` (see
   * {@link transcriptVisibleTo}). Absent on a transcript built by hand.
   */
  userMessagePart?: TurnSlicePart
  /** Resolved user-controlled character (if any). */
  userCharacterId?: string
  userCharacterName?: string
  userCharacterPronouns?: Pronouns | null
  /** ASSISTANT participants that spoke during the turn, ordered by first contribution. */
  characterSlices: TurnCharacterSlice[]
  /**
   * Lines of this turn an earlier committed extraction already covered (the
   * part at or before `extractAfterMessageId`), grouped the same way. Context
   * only: rendered under their own heading, never extraction material, and
   * capped at {@link PRIOR_CONTEXT_MAX_MESSAGES} messages. Absent when the
   * whole turn is new (bug 245).
   */
  priorSlices?: TurnCharacterSlice[]
  /** The most recent ASSISTANT message ID in the turn — used as sourceMessageId on derived memories. */
  latestAssistantMessageId: string | null
  /**
   * The last line of the new part that says something: what a listener's
   * memories are stamped with. Not {@link latestAssistantMessageId}, which can
   * be a blank reply, and a blank line's memories are no part of the turn's.
   * Absent on a transcript built by hand.
   */
  latestContributionMessageId?: string | null
  /**
   * Wall-clock anchor for the whole turn: `createdAt` of the most recent
   * message collected (opener or assistant). Feeds the extraction CLOCK and
   * the fallback `occurredAt` stamp. Null when nothing carried a timestamp.
   */
  turnTimestamp: string | null
}

/**
 * A chat's message rows (`type: 'message'`), chronological — the one read of
 * a transcript every extraction path starts from.
 *
 * A swipe group contributes only its newest variant (`withoutSupersededSwipes`):
 * the variants a regenerate replaced are not what was said, and reading them
 * would form their memories again beside the new line's (#236).
 */
export async function loadChatMessageEvents(chatId: string): Promise<MessageEvent[]> {
  const { getRepositories } = await import('@/lib/repositories/factory')
  const messages = (await getRepositories().chats.getMessages(chatId)).filter(
    (m) => m.type === 'message',
  ) as unknown as MessageEvent[]
  return withoutSupersededSwipes(messages)
}

/** Whether a message opens a turn: a USER message that is not a staff row. */
export function opensTurn(m: MessageEvent): boolean {
  return m.type === 'message' && m.role === 'USER' && !m.systemSender
}

/**
 * Find the most recent non-system USER message in chat history.
 * Returns null if no qualifying user message exists (fresh chat, greeting-only).
 */
export function findTurnOpenerMessageId(messages: MessageEvent[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (opensTurn(m)) return m.id
  }
  return null
}

/**
 * The latest message that closes an autonomous-room turn: a non-staff,
 * non-silent ASSISTANT line from a seat. Null when there is none.
 */
export function findAutonomousTurnAnchorMessageId(messages: MessageEvent[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (isAutonomousTurnAnchor(messages[i])) return messages[i].id
  }
  return null
}

export function isAutonomousTurnAnchor(m: MessageEvent): boolean {
  return m.type === 'message' && m.role === 'ASSISTANT' && !m.systemSender && !m.isSilentMessage && !!m.participantId
}

/**
 * Whether extraction reads words from a line: a user's or a seat's, and not a
 * staff row, a tool row, a silent line, a reply that came back blank or a line that
 * drew on a file closed to embedding. A line it reads nothing from formed no memory. {@link buildTurnTranscript} goes by it.
 */
export function isReadByExtraction(m: MessageEvent): boolean {
  return (opensTurn(m) || isAutonomousTurnAnchor(m)) && m.content.trim() !== '' && !drewOnClosedFile(m)
}

/**
 * Whether a line of the running turn drew on a file closed to embedding, so that what
 * is written next in it does too: it is written with that line in its context.
 *
 * The turn is every line since the last one that opened a turn ({@link opensTurn}).
 * Where nobody opens one, every reply is a turn of its own and none carries over: an
 * autonomous room, and a chat of model-played characters in which no user has spoken.
 *
 * The Librarian's note of a save in Document Mode ({@link isSaveNote}) can be marked and
 * carries nothing over: it is the person's act, and no character read the file.
 *
 * `regenerated` is the line being written again: the turn is then the one it stands in,
 * the lines after it included, and for a turn of one reply its earlier versions.
 */
export function turnDrewOnClosedFile(
  messages: readonly ChatEvent[],
  chat: { chatType?: string | null; participants: ChatParticipantBase[] },
  regenerated?: Pick<MessageEvent, 'id' | 'swipeGroupId'>,
): boolean {
  const lines = messages.filter((m): m is MessageEvent => m.type === 'message')
  const isVersion = (m: MessageEvent) =>
    !!regenerated && (m.id === regenerated.id || (!!regenerated.swipeGroupId && m.swipeGroupId === regenerated.swipeGroupId))
  const everyReplyIsATurn = chat.chatType === 'autonomous' || (!lines.some(opensTurn) && isAllLLMChat(chat.participants))
  if (everyReplyIsATurn) return lines.some(m => isVersion(m) && drewOnClosedFile(m))
  const from = regenerated ? lines.findIndex(m => m.id === regenerated.id) : lines.length
  const start = lines.slice(0, from === -1 ? lines.length : from).findLastIndex(opensTurn) + 1
  const next = regenerated ? lines.findIndex((m, i) => i >= start && opensTurn(m)) : -1
  return lines.slice(start, next === -1 ? lines.length : next).some(m => drewOnClosedFile(m) && !isSaveNote(m))
}

/** The character seat a line was said from, or null. */
function characterSeatOf(m: MessageEvent, participants: readonly ChatParticipantBase[]): ChatParticipantBase | null {
  const seat = participants.find(p => p.id === m.participantId)
  return seat?.type === 'CHARACTER' && seat.characterId ? seat : null
}

/**
 * Whether a line alone gives a turn something to form memories from: a
 * character's reply, or a user's line said as a character the user plays. Of a
 * turn with no such line nothing is extracted. {@link buildTurnTranscript} goes
 * by it.
 */
export function isCharacterContribution(m: MessageEvent, participants: readonly ChatParticipantBase[]): boolean {
  const seat = isReadByExtraction(m) ? characterSeatOf(m, participants) : null
  return !!seat && (!opensTurn(m) || seat.controlledBy === 'user')
}

/** How a turn is addressed for extraction: its USER opener, and (autonomous rooms) the message that closes it. */
export interface ExtractionTurnLocator {
  turnOpenerMessageId: string | null
  extractionAnchorMessageId?: string | null
  /**
   * Lines at or before this message are context, not material (bug 245). Set
   * by {@link listExtractionTurns} for an autonomous room (the previous
   * speaker's anchor); a live job takes it from the chat's `turn` cursor.
   */
  extractAfterMessageId?: string | null
}

/** The most already-extracted messages a transcript keeps as context (bug 245). */
export const PRIOR_CONTEXT_MAX_MESSAGES = 8

/**
 * Every turn of a chat, as extraction addresses them — the one scan the
 * queue-memories action, the dry run, the regenerate and the SillyTavern
 * import share.
 *
 *  - An ordinary chat: one null-opener turn for the greeting when any
 *    character line comes before the first user message (the live trigger
 *    enqueues it when the greeting finalizes), then one turn per non-staff
 *    USER message (each opens a turn). A chat with no user message and some
 *    character line is just the greeting turn; with neither, no turns.
 *  - An autonomous room: no USER opener ever, so one turn per closing
 *    ASSISTANT line, each anchored on it (the live trigger's shape).
 */
export function listExtractionTurns(
  messages: MessageEvent[],
  chatType: string | null | undefined,
): ExtractionTurnLocator[] {
  if (chatType === 'autonomous') {
    // Each speaker's turn is read past the previous anchor; without the bound
    // every job would re-read the room from its first line (bug 245).
    const anchors = messages.filter(isAutonomousTurnAnchor)
    return anchors.map((m, i) => ({
      turnOpenerMessageId: null,
      extractionAnchorMessageId: m.id,
      extractAfterMessageId: i > 0 ? anchors[i - 1].id : null,
    }))
  }
  const firstOpener = messages.findIndex(opensTurn)
  const beforeFirstOpener = firstOpener === -1 ? messages : messages.slice(0, firstOpener)
  const turns: ExtractionTurnLocator[] = beforeFirstOpener.some(isAutonomousTurnAnchor) ? [{ turnOpenerMessageId: null }] : []
  for (const m of messages) if (opensTurn(m)) turns.push({ turnOpenerMessageId: m.id })
  return turns
}

interface BuildTurnTranscriptOptions {
  /** The USER message that opened the turn. Pass null for greeting-only turns. */
  turnOpenerMessageId: string | null
  /**
   * Optional terminal ASSISTANT message ID. When set, the forward walk
   * stops after collecting the message whose id matches — used by
   * autonomous chats so each speaker's turn becomes its own transcript
   * rather than re-extracting the whole tail every time.
   */
  extractionAnchorMessageId?: string | null
  /**
   * The last message an earlier extraction of this stretch covered. When it
   * falls inside the turn, everything up to and including it (the opener's
   * slice too) becomes `priorSlices` — context, not material. It need not be a
   * character's line: when the line read last is deleted, the bound steps back
   * to whatever came before it, a staff row or the opener itself (#1122).
   * A bound outside the turn (an older turn's line, or a later one from a
   * concurrent job) is ignored, so it can never hide a turn's own lines (bug 245).
   */
  extractAfterMessageId?: string | null
  userCharacterId?: string
  userCharacterName?: string
  userCharacterPronouns?: Pronouns | null
}

interface TurnLine {
  message: MessageEvent
  /** The line's place in the message list. */
  index: number
  character: Character
}

function partOf(m: MessageEvent, text: string): TurnSlicePart {
  return {
    messageId: m.id,
    text,
    participantId: m.participantId ?? null,
    targetParticipantIds: m.targetParticipantIds ?? null,
    createdAt: m.createdAt ?? null,
    ...(isEstablishedFact(m) ? { isEstablishedFact: true } : {}),
  }
}

/** A slice's parts; a hand-built slice is one part said to the whole room. */
function partsOf(slice: TurnCharacterSlice): TurnSlicePart[] {
  return slice.parts ?? [{
    messageId: slice.contributingMessageIds[slice.contributingMessageIds.length - 1] ?? '',
    text: slice.text,
    participantId: null,
    targetParticipantIds: null,
    createdAt: slice.lastMessageCreatedAt ?? null,
  }]
}

/** Group lines into per-speaker slices, ordered by first contribution. */
function groupIntoSlices(lines: readonly TurnLine[]): TurnCharacterSlice[] {
  const slices = new Map<string, TurnCharacterSlice>()
  for (const { message: m, character } of lines) {
    const existing = slices.get(character.id)
    const part = partOf(m, m.content)
    if (existing) {
      existing.text = existing.text.length
        ? `${existing.text}\n\n${m.content}`
        : m.content
      existing.contributingMessageIds.push(m.id)
      existing.lastMessageCreatedAt = m.createdAt ?? existing.lastMessageCreatedAt
      existing.parts = [...(existing.parts ?? []), part]
    } else {
      slices.set(character.id, {
        characterId: character.id,
        characterName: character.name,
        characterPronouns: character.pronouns ?? null,
        text: m.content,
        contributingMessageIds: [m.id],
        lastMessageCreatedAt: m.createdAt ?? null,
        parts: [part],
      })
    }
  }
  return [...slices.values()]
}

/**
 * The turn as one stretch of material: its already-extracted lines folded back
 * into the slices they belong to (prior lines first). For an observer who
 * joined the turn after an earlier extraction, everything said in it is new
 * (bug 245). A transcript with no prior lines is returned as it is.
 */
export function withPriorAsMaterial(transcript: TurnTranscript): TurnTranscript {
  if (!transcript.priorSlices?.length) return transcript
  const merged = new Map<string, TurnCharacterSlice>()
  for (const slice of [...transcript.priorSlices, ...transcript.characterSlices]) {
    const key = `${slice.isUserControlled ? 'user' : 'ai'}:${slice.characterId}`
    const existing = merged.get(key)
    if (existing) {
      merged.set(key, {
        ...existing,
        text: `${existing.text}\n\n${slice.text}`,
        contributingMessageIds: [...existing.contributingMessageIds, ...slice.contributingMessageIds],
        lastMessageCreatedAt: slice.lastMessageCreatedAt ?? existing.lastMessageCreatedAt,
        ...(existing.parts || slice.parts ? { parts: [...partsOf(existing), ...partsOf(slice)] } : {}),
      })
    } else {
      merged.set(key, {
        ...slice,
        contributingMessageIds: [...slice.contributingMessageIds],
        ...(slice.parts ? { parts: [...slice.parts] } : {}),
      })
    }
  }
  const { priorSlices: _prior, ...rest } = transcript
  return { ...rest, characterSlices: [...merged.values()] }
}

/**
 * Build a per-turn transcript from chat history.
 *
 * Walks forward from the turn opener (exclusive) to the end of the message list,
 * grouping ASSISTANT messages by participantId. Skips system whispers (Host,
 * Librarian, Concierge, etc.), tool messages, and silent-mode messages — none
 * of those represent participant speech.
 *
 * If `turnOpenerMessageId` is null we treat every assistant message in the
 * history as belonging to "the current turn"; the user-message side of the
 * transcript is null and the user-pass extraction skips itself. When
 * `extractionAnchorMessageId` is set, the walk stops after collecting the
 * anchor — autonomous chats use this to bound each character's slice.
 */
export function buildTurnTranscript(
  messages: MessageEvent[],
  participants: ChatParticipantBase[],
  participantCharacters: Map<string, Character>,
  options: BuildTurnTranscriptOptions,
): TurnTranscript {
  const lines: TurnLine[] = []
  let userMessage: string | null = null
  let userSlice: TurnCharacterSlice | null = null
  let userMessagePart: TurnSlicePart | undefined = undefined
  let latestAssistantMessageId: string | null = null
  let turnTimestamp: string | null = null

  let scanning = options.turnOpenerMessageId === null
  // The turn's stretch of the message list, half-open; -1 until it begins.
  let start = scanning ? 0 : -1
  let end = messages.length
  for (const [index, m] of messages.entries()) {
    if (m.type !== 'message') continue

    if (!scanning) {
      if (m.id === options.turnOpenerMessageId && m.role === 'USER') {
        scanning = true
        start = index
        turnTimestamp = m.createdAt ?? turnTimestamp
        // Files sent with no words (#1094) open the turn, but nobody said
        // anything: no user message, and no slice to form a memory from.
        if (!isReadByExtraction(m)) continue
        // An opener posted as established fact reaches the extractor framed,
        // so it is remembered as a fact of the world, not as the user's claim.
        userMessage = m.isEstablishedFact ? frameEstablishedFact(m.content, { kind: 'seat', voice: 'plain' }) : m.content
        userMessagePart = partOf(m, userMessage)
        // Promote a user-controlled opener to a first-class slice so its driver
        // forms memories. The opener's participantId authoritatively identifies
        // which user character spoke this turn (more reliable than the singular
        // userCharacterId option, which is just the first user-controlled
        // participant). Built before the forward walk; prepended below so it
        // reads first chronologically.
        if (isCharacterContribution(m, participants)) {
          const character = participantCharacters.get(characterSeatOf(m, participants)!.characterId!)
          if (character) {
            userSlice = {
              characterId: character.id,
              characterName: character.name,
              characterPronouns: character.pronouns ?? null,
              text: userMessage,
              contributingMessageIds: [m.id],
              lastMessageCreatedAt: m.createdAt ?? null,
              isUserControlled: true,
              parts: [userMessagePart],
            }
          }
        }
      }
      continue
    }

    if (opensTurn(m)) {
      end = index
      break
    }

    if (!isAutonomousTurnAnchor(m)) continue
    const seat = characterSeatOf(m, participants)
    const character = seat && participantCharacters.get(seat.characterId!)
    if (!character) continue

    // A blank reply says nothing, and one that drew on a closed file is not
    // remembered, but each holds its place as the turn's last line.
    if (isCharacterContribution(m, participants)) lines.push({ message: m, index, character })
    latestAssistantMessageId = m.id
    turnTimestamp = m.createdAt ?? turnTimestamp

    if (options.extractionAnchorMessageId && m.id === options.extractionAnchorMessageId) {
      end = index + 1
      break
    }
  }

  // Split at the bound when it falls inside this turn (bug 245, #1122).
  const boundIndex = options.extractAfterMessageId
    ? messages.findIndex(m => m.id === options.extractAfterMessageId)
    : -1
  const bounded = boundIndex !== -1 && start !== -1 && boundIndex >= start && boundIndex < end
  const material = bounded ? lines.filter(l => l.index > boundIndex) : lines
  const prior = bounded ? lines.filter(l => l.index <= boundIndex).slice(-PRIOR_CONTEXT_MAX_MESSAGES) : []
  const materialSlices = groupIntoSlices(material)
  const priorSlices = groupIntoSlices(prior)
  // The opener was read with the turn's first extraction; once the bound is
  // inside the turn it is context too.
  if (userSlice) (bounded ? priorSlices : materialSlices).unshift(userSlice)

  const latestContributionMessageId = material.at(-1)?.message.id ?? (bounded ? null : userSlice?.contributingMessageIds[0]) ?? null

  return {
    turnOpenerMessageId: options.turnOpenerMessageId,
    userMessage,
    ...(userMessagePart ? { userMessagePart } : {}),
    userCharacterId: options.userCharacterId,
    userCharacterName: options.userCharacterName,
    userCharacterPronouns: options.userCharacterPronouns,
    characterSlices: materialSlices,
    ...(priorSlices.length > 0 ? { priorSlices } : {}),
    latestAssistantMessageId,
    latestContributionMessageId,
    turnTimestamp,
  }
}

/**
 * The turn as one seat heard it: every whisper that seat neither sent nor
 * received is taken out (`filterWhisperMessages`, the one visibility rule),
 * a slice left with nothing is dropped, and a whispered opener it was not
 * party to reads as no opener. A holder with no seat hears only the room.
 * With a `historyCut` (`historyCutOf`), what was said before it goes the same
 * way, established facts excepted (#1103). A transcript that loses nothing is
 * returned as it is.
 */
export function transcriptVisibleTo(
  transcript: TurnTranscript,
  seatId: string | null,
  historyCut: string | null = null,
): TurnTranscript {
  const viewer = seatId ?? ''
  const heardOf = (parts: TurnSlicePart[]): TurnSlicePart[] =>
    filterMessagesByHistoryAccess(
      filterWhisperMessages(parts, viewer).map(part => ({
        part,
        createdAt: part.createdAt ?? undefined,
        isEstablishedFact: part.isEstablishedFact,
      })),
      historyCut,
    ).map(row => row.part)
  const narrow = (slices: TurnCharacterSlice[]): TurnCharacterSlice[] => {
    const out: TurnCharacterSlice[] = []
    for (const slice of slices) {
      const parts = partsOf(slice)
      const heard = heardOf(parts)
      if (heard.length === parts.length) {
        out.push(slice)
        continue
      }
      if (heard.length === 0) continue
      out.push({
        ...slice,
        text: heard.map(p => p.text).join('\n\n'),
        contributingMessageIds: heard.map(p => p.messageId),
        lastMessageCreatedAt: heard[heard.length - 1].createdAt ?? slice.lastMessageCreatedAt ?? null,
        parts: heard,
      })
    }
    return out
  }
  const openerHeard = !transcript.userMessagePart || heardOf([transcript.userMessagePart]).length > 0
  const characterSlices = narrow(transcript.characterSlices)
  const priorSlices = transcript.priorSlices ? narrow(transcript.priorSlices) : undefined
  const unchanged = openerHeard
    && characterSlices.length === transcript.characterSlices.length
    && characterSlices.every((s, i) => s === transcript.characterSlices[i])
    && (priorSlices?.length ?? 0) === (transcript.priorSlices?.length ?? 0)
    && (priorSlices ?? []).every((s, i) => s === transcript.priorSlices![i])
  if (unchanged) return transcript
  const { priorSlices: _prior, ...rest } = transcript
  return {
    ...rest,
    userMessage: openerHeard ? transcript.userMessage : null,
    characterSlices,
    ...(priorSlices && priorSlices.length > 0 ? { priorSlices } : {}),
  }
}
