/**
 * Turn phase: the trailing context sections, and the message that carries them.
 *
 * The sections ride the uncached tail of the request, in their one order (see
 * `TrailingSections`). They are composed once and delivered by one function,
 * `composeTrailingMessage`, onto the new user message when there is one or as
 * their own trailing user message when there is not — two hand-kept copies of
 * that list is how recall, mail and the Core whisper went missing from turns
 * with no new user message while their side effects still ran (bug 199).
 */

import { getRepositories } from '@/lib/repositories/factory'
import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import { loadSpeakerNames, speakerLabel, type SpeakerNames } from '@/lib/chat/speaker-names'
import { presenceOf, spokenText } from '@/lib/chat/absent-mentions'
import { renderOffSceneCard } from '@/lib/services/host-notifications/writer'
import { loadOutwardCast, outwardOf, ROOM_VIEWER, seatViewer } from '@/lib/characters/outward'
import { buildTurnSkipInstruction } from '@/lib/chat/turn-manager/skip-signal'
import { buildTurnYieldInstruction } from '@/lib/chat/turn-manager/yield-signal'
import {
  buildClosingEcho,
  buildReferentLedger,
  REFERENT_LEDGER_WINDOW_LINES,
  type ReferentLedgerLine,
  type ReferentLedgerPerson,
} from './referent-ledger'
import type { TurnTranscript } from './turn-transcript'
import type { Character, ChatMetadataBase, ChatParticipantBase } from '@/lib/schemas/types'
import type { ContextMessage } from '../context-manager'

/** Between the new user message and the sections, and between sections. */
const TRAILING_SECTION_SEPARATOR = '\n\n---\n\n'

/**
 * The trailing sections, in their one order: who the character is (the Core
 * whisper), what it remembers (recall), what arrived for it (mail), what it is
 * carrying (progressions, then the Inventory), what the operator says is so
 * (the inform block — after recall, so a memory that contradicts it comes
 * first — then the established facts posted since the seat last spoke, so
 * the operator's vouched words travel together), which documents the operator
 * pointed at (the document references), who the conversation is about (the referent ledger), the line being
 * answered (the closing echo), the whisper-reply note when that line (or any
 * since the seat last spoke) was whispered to it, and the turn notes last. Empty-is-absent: an
 * empty section adds nothing, not even a separator.
 */
export interface TrailingSections {
  coreWhisper: string
  recall: string
  mail: string
  progressions: string
  inventory: string
  /** Disguises in the room this seat wears or is in on (`lib/disguises/prompt-section.ts`); '' when none. */
  disguise?: string
  inform: string | null
  /** Established facts since this seat last spoke (`established-fact-reminder.ts`); '' when none. */
  establishedFacts?: string
  /** Documents the operator pointed at with `#`, for a seat that can read them itself (`doc-references-section.ts`); '' when none. */
  docReferences?: string
  referentLedger: string
  closingEcho: string
  /** A whisper reached this seat since it last spoke (`whisper-privacy.ts`); '' otherwise. */
  whisperReply?: string
  turnSkip: string
  turnYield: string
  /** The chat's first line: the opening note (`buildOpeningInstruction`); '' otherwise. */
  turnOpening?: string
  storyteller?: string
}

function orderedSections(s: TrailingSections): string[] {
  return [
    s.coreWhisper,
    s.recall,
    s.mail,
    s.progressions,
    s.inventory,
    s.disguise,
    s.inform,
    s.establishedFacts,
    s.docReferences,
    s.referentLedger,
    s.closingEcho,
    s.whisperReply,
    s.turnSkip,
    s.turnYield,
    s.turnOpening,
    s.storyteller,
  ].filter((section): section is string => !!section)
}

/**
 * The message that carries the trailing sections.
 *
 * With a new user message they follow it in the same message. Without one (a
 * chained speaker, a continue, a nudge, an autonomous turn) they ride their
 * own trailing `user` message — Anthropic 4.6+ rejects an assistant tail — led
 * by the scene note, which is about the scene where the rest are about the
 * character. That message may follow a user-role line (every other seat's line
 * is attributed `user` in a multi-character chat); OpenAI-compatible APIs
 * accept adjacent user messages, Anthropic's combines them, and the Google
 * plugin merges them before sending.
 *
 * Null when there is neither a new user message nor any section.
 */
export function composeTrailingMessage(input: {
  newUserMessage?: string
  /** The new user message's `name`, in a multi-character chat. */
  newUserName?: string
  sections: TrailingSections
  /** The chained-turn scene note (`buildUserNarrationAnchor`); '' when it does not apply. */
  narrationAnchor: string
}): ContextMessage | null {
  const sections = orderedSections(input.sections)
  if (input.newUserMessage) {
    return {
      role: 'user',
      content: [input.newUserMessage, ...sections].join(TRAILING_SECTION_SEPARATOR),
      name: input.newUserName,
      metadata: { isUserTurn: true },
    }
  }
  const trailingOnly = [input.narrationAnchor, ...sections].filter(section => !!section)
  return trailingOnly.length > 0 ? { role: 'user', content: trailingOnly.join(TRAILING_SECTION_SEPARATOR) } : null
}

/**
 * The opening note: the chat is beginning, and this character speaks first.
 * Ephemeral, in the register of the other Turn notes — never in system block 1,
 * never persisted. Model-facing, so plain.
 */
export function buildOpeningInstruction(operatorName: string): string {
  return `[Turn note from the Salon — not spoken by any character]
The chat is beginning now, and you speak first. Open in character, briefly and
in keeping with the scene, and invite ${operatorName} to engage. Speak only for
yourself.`
}

/**
 * The ephemeral Turn notes — never persisted, read last of all. The skip note
 * when the orchestrator has decided this character may pass; the yield note
 * when the operator has raised a hand and this is the character asked; the
 * opening note on a chat's first line.
 */
export function buildTurnNotes(input: {
  turnSkip?: { offerSkip: boolean; recentlyAddressed: boolean; characterName: string }
  offerYield?: boolean
  opening?: boolean
  operatorName: string
  chatId: string
  participantId?: string
}): { turnSkip: string; turnYield: string; turnOpening: string } {
  const turnSkip = input.turnSkip?.offerSkip
    ? buildTurnSkipInstruction(input.turnSkip.characterName, input.turnSkip.recentlyAddressed)
    : ''
  const turnYield = input.offerYield ? buildTurnYieldInstruction(input.operatorName) : ''
  if (turnYield) {
    logger.debug('[TurnYield] Offering the yield note to the next speaker', {
      chatId: input.chatId,
      participantId: input.participantId,
    })
  }
  const turnOpening = input.opening ? buildOpeningInstruction(input.operatorName) : ''
  if (turnOpening) {
    logger.debug('[Opening] Adding the opening note to the first line\'s context', {
      chatId: input.chatId,
      participantId: input.participantId,
    })
  }
  return { turnSkip, turnYield, turnOpening }
}

/**
 * The referent ledger and the closing echo: who the last few spoken lines
 * were about, and the line being answered, repeated after recall so it is the
 * last thing the model reads about the conversation. Reads only, and never
 * fails the turn (`referent-ledger.ts`).
 */
/** One spoken line in the recent window, as {@link recentSpokenLines} returns it. */
export interface RecentSpokenLine {
  content: string
  role?: string
  participantId?: string | null
  /** When the line was spoken: a line is labelled by the name its seat went by then. */
  createdAt?: string | null
  /** True for the new user message, appended because it is not yet persisted. */
  isNewUserMessage?: boolean
}

/**
 * The recent window both the referent ledger and the lore (`lib/atlas/prompt-section.ts`) read: the
 * last {@link REFERENT_LEDGER_WINDOW_LINES} spoken lines (`spokenText`),
 * oldest first, plus the new user message when it is not yet persisted (it is
 * still the line being answered). One read of the shared transcript, so both
 * sections agree on the window.
 */
export async function recentSpokenLines(input: {
  transcript: TurnTranscript
  newUserMessage?: string
}): Promise<RecentSpokenLine[]> {
  const events = await input.transcript.events()
  const lines: RecentSpokenLine[] = []
  for (let i = events.length - 1; i >= 0 && lines.length < REFERENT_LEDGER_WINDOW_LINES; i--) {
    const m = events[i] as Parameters<typeof spokenText>[0] & { participantId?: string | null; createdAt?: string | null }
    const content = spokenText(m)
    if (content) lines.unshift({ content, role: m.role, participantId: m.participantId ?? null, createdAt: m.createdAt ?? null })
  }
  const latest = lines[lines.length - 1]
  if (input.newUserMessage && latest?.content.trim() !== input.newUserMessage.trim()) {
    lines.push({ content: input.newUserMessage, role: 'USER', isNewUserMessage: true })
  }
  return lines
}

/** A workspace character as the trailing sections read them. */
export type WorkspacePerson = Awaited<ReturnType<ReturnType<typeof getRepositories>['characters']['findByUserId']>>[number]

export async function buildReferentSections(input: {
  chat: ChatMetadataBase
  userId: string
  character: Character
  userCharacter?: { name: string } | null
  respondingParticipant?: ChatParticipantBase
  allParticipants?: ChatParticipantBase[]
  activeUserParticipantId?: string | null
  newUserMessage?: string
  transcript: TurnTranscript
  /** The recent window, when the caller has it (shared with the lore). */
  recentLines?: Promise<RecentSpokenLine[]>
  /** The workspace's characters, when the caller has them (shared with the lore). */
  workspaceCharacters?: Promise<WorkspacePerson[]>
  /** The turn's speaker names, when the caller has read them; read here otherwise. */
  speakerNames?: SpeakerNames
}): Promise<{ referentLedger: string; closingEcho: string }> {
  const { chat, respondingParticipant } = input
  try {
    const participants = input.allParticipants ?? chat.participants ?? []
    const speakerNames = input.speakerNames ?? await loadSpeakerNames({ id: chat.id, participants })
    const userName = input.userCharacter?.name || 'User'
    type SpokenRow = { role?: string; participantId?: string | null; createdAt?: string | null }
    const labelFor = (m: SpokenRow): string => {
      const label = speakerLabel(
        {
          role: (m.role || '').toUpperCase() as 'USER' | 'ASSISTANT',
          participantId: m.participantId ?? undefined,
          createdAt: m.createdAt ?? null,
        },
        speakerNames,
      )
      return label === 'User' ? userName : label
    }
    const isResponderLine = (m: SpokenRow): boolean =>
      respondingParticipant
        ? m.participantId === respondingParticipant.id
        : (m.role || '').toUpperCase() === 'ASSISTANT'

    // The new user message is normally persisted before the context is built;
    // when it is not (or not yet), it is still the line being answered.
    const userSpeaker = (input.activeUserParticipantId && speakerNames.get(input.activeUserParticipantId)) || userName
    const recent = await (input.recentLines ?? recentSpokenLines({ transcript: input.transcript, newUserMessage: input.newUserMessage }))
    const spoken: ReferentLedgerLine[] = recent.map(line => line.isNewUserMessage
      ? { speaker: userSpeaker, isResponder: false, content: line.content }
      : { speaker: labelFor(line), isResponder: isResponderLine(line), content: line.content })

    // The room as the responding seat knows it. Every person the ledger may
    // name is a workspace character, so the workspace list is all the cast
    // needs to read.
    const viewer = respondingParticipant ? seatViewer(respondingParticipant.id) : ROOM_VIEWER
    const workspace = await (input.workspaceCharacters ?? getRepositories().characters.findByUserId(input.userId))
    const cast = await loadOutwardCast({ id: chat.id, participants }, viewer, { characters: workspace, charactersOnly: true })
    const seats = cast.seated()

    // The same presence rule the Salon's name chips use: who the cast shows on
    // a seat, and an unseated persona wherever the operator speaks without one.
    const isInRoom = presenceOf({
      cast,
      chatType: chat.chatType,
      personaName: input.userCharacter?.name,
    })
    const people: ReferentLedgerPerson[] = workspace.map(c => {
      // A seat this viewer knows to be this character is listed as it appears.
      const seated = seats.find(s => s.outward.knownCharacterId === c.id)
      if (seated) {
        return {
          id: c.id,
          name: seated.outward.name,
          aliases: seated.outward.aliases,
          pronouns: seated.outward.pronouns,
          inRoom: true,
        }
      }
      const inRoom = isInRoom(c)
      return {
        id: c.id,
        name: c.name,
        aliases: c.aliases ?? null,
        pronouns: c.pronouns ?? null,
        inRoom,
        archived: !!c.archivedAt,
        // Absent people bring their card — the particulars the Salon's
        // name-chip popup shows the operator.
        renderCard: inRoom
          ? undefined
          : () => renderOffSceneCard({ id: c.id, outward: outwardOf(c, viewer) }, input.userCharacter?.name),
      }
    })
    // A seat the viewer cannot place is still someone in the room, by the
    // name it goes by. Never the responder's own seat.
    for (const s of seats) {
      if (s.outward.knownCharacterId !== null || s.participant.id === respondingParticipant?.id) continue
      people.push({
        id: `seat:${s.participant.id}`,
        name: s.outward.name,
        aliases: s.outward.aliases,
        pronouns: s.outward.pronouns,
        inRoom: true,
      })
    }
    logger.debug('[ReferentLedger] People from the responding seat\'s cast', {
      chatId: chat.id,
      viewer: viewer.kind,
      workspace: workspace.length,
      seated: seats.length,
      people: people.length,
    })

    return {
      referentLedger: buildReferentLedger({ lines: spoken, people, responderId: input.character.id }),
      closingEcho: buildClosingEcho({ newUserMessage: input.newUserMessage, speakerName: userSpeaker }),
    }
  } catch (error) {
    logger.warn('[ReferentLedger] Could not build the referent ledger; turn continues', {
      chatId: chat.id,
      error: getErrorMessage(error),
    })
    return { referentLedger: '', closingEcho: '' }
  }
}
