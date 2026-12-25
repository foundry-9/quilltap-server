/**
 * The conversation a researched consult reads — the scene, as the seat that
 * ran the tool sees it.
 *
 * A researched custom-tool consult (`./llm-research`) is shown the
 * conversation it was run from, so it can work out what a free-form question
 * means. This module decides which messages it sees and renders them:
 *
 * - **Which messages.** With a caller seat, the seat's own view: public
 *   messages plus the whispers it sent or received, from where the chat's
 *   history begins for it (`heardBySeat`, the rule `read_conversation` and
 *   `search` use).
 *   With no seat — an operator's run with no character, or a trigger run
 *   nobody made — public messages only: the answer posts to the room, so a
 *   wider view would let whispered content surface in a public result.
 *   Of a regenerated reply, the newest version (`withoutSupersededSwipes`).
 * - **Which text.** A Staff message is read as a model in that chat reads it:
 *   the persona-free body when the chat is opaque anywhere (`modelFacingBody`),
 *   never the operator's display text by default.
 * - **What counts as conversation.** `toVisibleConversationMessage` — the one
 *   rule: no TOOL or SYSTEM rows, no record-only rows (the inform record, the
 *   off-scene card), established facts framed. Reasoning is never read; it is
 *   a separate, display-only field.
 * - **Which Staff posts.** Only the scene ({@link staffPostIsScene}): settled
 *   facts, the Host's scenario, Pascal's posts (an instrument's earlier
 *   answers are part of the scene), Carina's answers and announcements the
 *   operator wrote. The context a seat's model is also handed — store
 *   overviews, recalled memories, advisories, identity and attire posts, turn
 *   mechanics — is left out: it repeats, and it crowds the dialogue out of the
 *   window.
 * - **The window.** The newest {@link RESEARCH_TRANSCRIPT_MESSAGES} lines,
 *   within {@link RESEARCH_TRANSCRIPT_CHARS} characters, oldest dropped first.
 * - **Rendering.** `renderLabelledTranscript`, labelled by speaker.
 *
 * Pure: the caller reads the chat, the names and the characters.
 *
 * @module lib/pascal/research-transcript
 */

import { heardBySeat, type ReachChat } from '@/lib/chat/context/seat-reach';
import { modelFacingBody } from '@/lib/chat/context/opaque-anywhere';
import { resolveAnnouncerName } from '@/lib/chat/context/announcement-attribution';
import { isEstablishedFact } from '@/lib/chat/established-fact';
import {
  renderLabelledTranscript,
  transcriptLineLabel,
  type SpeakerNames,
  type TranscriptLine,
} from '@/lib/chat/speaker-names';
import { staffDisplayName } from '@/lib/chat/staff-display-names';
import { isHostScenarioPost } from '@/lib/services/host-notifications/scenario-kinds';
import { toVisibleConversationMessage } from '@/lib/memory/cheap-llm-tasks/chat-tasks';
import type { ChatEvent, MessageEvent } from '@/lib/schemas/types';
import { withoutSupersededSwipes } from '@/lib/chat/swipe-variants';

/** Most messages a researched consult is shown. A starting point, to tune. */
export const RESEARCH_TRANSCRIPT_MESSAGES = 30;

/** Most characters of conversation a researched consult is shown. A starting point, to tune. */
export const RESEARCH_TRANSCRIPT_CHARS = 12_000;

/** How a Staff post is labelled when the chat is opaque anywhere: no Staff name reaches the researcher. */
export const OPAQUE_STAFF_SPEAKER = 'Narration';

/** Appended to the speaker of a line that was not said to the whole room. */
export const WHISPERED_SUFFIX = ' (whispered)';

export interface ResearchTranscriptInput {
  /** The chat, for what its caller seat may read. */
  chat: ReachChat;
  /** The chat's events, oldest first, as the repository returns them. */
  events: ReadonlyArray<ChatEvent>;
  /** The seat that ran the tool; null for a run with no character seat. */
  callerParticipantId: string | null;
  /** Whether the chat is opaque anywhere (`chatIsOpaqueAnywhere`). */
  opaqueAnywhere: boolean;
  /** participantId → name (`loadSpeakerNames`). */
  speakerNames: SpeakerNames;
  /** characterId → name, for a line announced as a character not seated by that id. */
  characterNamesById?: ReadonlyMap<string, string>;
  /** Override the window, for tests. */
  maxMessages?: number;
  maxChars?: number;
}

export interface ResearchTranscript {
  /** The rendered conversation; '' when there is nothing to show. */
  text: string;
  /** Lines in the rendered window. */
  messagesKept: number;
  /** Visible lines before the window was applied. */
  messagesVisible: number;
  /** Whether a caller seat's view was used (false = public messages only). */
  seatFiltered: boolean;
  /** Staff posts the seat could see that are not the scene, and so were left out. */
  staffLeftOut: number;
}

const isMessage = (event: ChatEvent): event is MessageEvent => event.type === 'message';

/** The kind of an announcement the operator wrote (Insert Announcement). */
const OPERATOR_ANNOUNCEMENT_KIND = 'announcement';

/** Staff members whose every post is part of the scene. */
const SCENE_STAFF_SENDERS: ReadonlySet<string> = new Set([
  // An instrument's earlier answers, and what changed hands.
  'pascal',
  // A question put to someone in the scene, and its reply.
  'carina',
]);

/**
 * Whether a Staff post is part of the scene a researcher reads.
 *
 * A seat's model is handed far more than the scene: Prospero's store
 * overviews, the Commonplace Book's recalled memories, the Concierge's
 * advisories, identity and attire posts, the Librarian's document notes, turn
 * mechanics. That is context for a character's own turn. It repeats, and early
 * in a chat it fills the window until the dialogue is dropped (91% of it,
 * measured on a live chat's fourth exchange). So a Staff post is in only by
 * name:
 *
 * - an established fact — settled truth of the story;
 * - the Host's scenario and its revisions — where the scene is;
 * - anything Pascal posted, and Carina's answers ({@link SCENE_STAFF_SENDERS});
 * - an announcement the operator wrote under a Staff name.
 *
 * Every other Staff post is left out, and so is any kind added later until it
 * is named here. A row with no Staff sender is not this function's business.
 */
export function staffPostIsScene(
  m: Pick<MessageEvent, 'systemSender' | 'systemKind' | 'isEstablishedFact'>
): boolean {
  if (!m.systemSender) return false;
  if (isEstablishedFact(m)) return true;
  if (isHostScenarioPost(m)) return true;
  if (SCENE_STAFF_SENDERS.has(m.systemSender)) return true;
  return m.systemKind === OPERATOR_ANNOUNCEMENT_KIND;
}

const isPrivate = (m: Pick<MessageEvent, 'targetParticipantIds'>): boolean =>
  !!m.targetParticipantIds && m.targetParticipantIds.length > 0;

/**
 * Build the conversation view. Never throws.
 */
export function buildResearchTranscript(input: ResearchTranscriptInput): ResearchTranscript {
  const { callerParticipantId, opaqueAnywhere, speakerNames } = input;
  const characterNames = input.characterNamesById ?? new Map<string, string>();
  const maxMessages = input.maxMessages ?? RESEARCH_TRANSCRIPT_MESSAGES;
  const maxChars = input.maxChars ?? RESEARCH_TRANSCRIPT_CHARS;

  const messages = withoutSupersededSwipes(input.events.filter(isMessage));
  // The seat's view, or the room's.
  const seen = callerParticipantId
    ? messages.filter(heardBySeat(input.chat, callerParticipantId, input.events))
    : messages.filter((m) => !isPrivate(m));

  const lines: TranscriptLine[] = [];
  let staffLeftOut = 0;
  for (const m of seen) {
    // Staff context is not the scene.
    if (m.systemSender && !staffPostIsScene(m)) {
      staffLeftOut += 1;
      continue;
    }
    const visible = toVisibleConversationMessage({ ...m, content: modelFacingBody(m, opaqueAnywhere) });
    if (!visible) continue;

    const line: TranscriptLine = {
      content: visible.content,
      role: visible.role,
      participantId: m.participantId ?? null,
      systemSender: m.systemSender ?? null,
      systemKind: m.systemKind ?? null,
      // A line carries the name its seat went by when it was spoken.
      createdAt: m.createdAt ?? null,
    };

    // Who said it. A seat line is named by `renderLabelledTranscript`, and so
    // is an established fact; a line announced under another name takes that
    // name; a Staff post takes the Staff member's name — unless the chat is
    // opaque anywhere, where no Staff name is shown to a model.
    if (!isEstablishedFact(m)) {
      const announcer = m.customAnnouncer ? resolveAnnouncerName(m.customAnnouncer, characterNames) : null;
      if (announcer) line.speaker = announcer;
      else if (m.systemSender) line.speaker = opaqueAnywhere ? OPAQUE_STAFF_SPEAKER : staffDisplayName(m.systemSender);
    }
    if (isPrivate(m)) line.speaker = `${transcriptLineLabel(line, speakerNames)}${WHISPERED_SUFFIX}`;

    lines.push(line);
  }

  // The window: the newest lines, then the oldest dropped until it fits. One
  // line is cut to the cap so a single long message cannot be the whole view.
  let kept = lines.slice(-Math.max(0, maxMessages));
  const render = (window: TranscriptLine[]): string =>
    renderLabelledTranscript(window, speakerNames, { maxChars });
  let text = render(kept);
  while (kept.length > 1 && text.length > maxChars) {
    kept = kept.slice(1);
    text = render(kept);
  }

  return {
    text,
    messagesKept: kept.length,
    messagesVisible: lines.length,
    seatFiltered: callerParticipantId !== null,
    staffLeftOut,
  };
}
