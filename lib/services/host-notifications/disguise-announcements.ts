/**
 * The Host's disguise announcements.
 *
 * Three ways the room may hear of a change of face (`DisguiseAnnouncement`):
 *
 *   - **swap** ("Slip out, stroll in") — to the room, a departure and an
 *     arrival. The public row is built from the real removal and join
 *     builders, joined, so its text is byte-identical to a real removal
 *     followed by a real join and can never drift. Only the operator's chip
 *     calls it a disguise.
 *   - **reveal** ("Before their very eyes") — the room watched; everyone
 *     present knows from here on.
 *   - **none** ("Not a word") — no public row.
 *
 * Whatever the choice, the wearer gets a private note (`disguise-note`), and
 * so does each seat let in on a covert disguise. They are the true record in
 * the transcript, and the operator sees them without the whisper toggle
 * (`OPERATOR_FACING_WHISPER_KINDS`). No row sets a presence `hostEvent`: the
 * seat never left.
 *
 * Those who learn the truth also remember it: `queueRevealMemories` queues the
 * job that admits the memory.
 *
 * Every row carries both voicings (`content` for the persona, `opaqueContent`
 * for an opaque room). Errors never propagate.
 *
 * Design of record: docs/developer/features/complete/disguises.md ("The Host's announcements").
 *
 * @module services/host-notifications/disguise-announcements
 */

import type { OutwardCharacter } from '@/lib/characters/outward/types';
import type { MessageEvent } from '@/lib/schemas/types';
import type { DisguiseAnnouncement } from '@/lib/schemas/chat-disguise-timeline.types';
import { revealMemoryRequest } from '@/lib/disguises/reveal-memories';
import { getErrorMessage } from '@/lib/error-utils';
import { logger } from '@/lib/logger';
import {
  buildAddContent,
  buildAddOpaqueContent,
  buildRemoveContent,
  buildRemoveOpaqueContent,
  identityOrDescriptionLines,
  postHostMessageWithTargets,
} from './writer';

/** `systemKind` of the public row when the room watched it happen. */
export const HOST_KIND_DISGUISE_REVEAL = 'disguise-reveal';
/** `systemKind` of the public "left and joined" row. */
export const HOST_KIND_DISGUISE_SWAP = 'disguise-swap';
/** `systemKind` of every private note. */
export const HOST_KIND_DISGUISE_NOTE = 'disguise-note';

/** What changed on the seat. */
export type DisguiseChange = 'put-on' | 'take-off' | 'change' | 'arrival';

/** One persona and one opaque voicing. */
export interface Voicings {
  content: string;
  opaqueContent: string;
}

// ---------------------------------------------------------------------------
// The public row
// ---------------------------------------------------------------------------

/**
 * "Left and joined": `leaving` departs and `arriving` arrives, exactly as a
 * real removal followed by a real join reads.
 */
export function buildDisguiseSwapContent(
  leavingName: string,
  arriving: OutwardCharacter,
  userCharacterName?: string | null,
): Voicings {
  return {
    content: `${buildRemoveContent(leavingName)}\n\n${buildAddContent(arriving, userCharacterName)}`,
    opaqueContent: `${buildRemoveOpaqueContent(leavingName)}\n\n${buildAddOpaqueContent(arriving, userCharacterName)}`,
  };
}

function cardBlock(character: OutwardCharacter, userCharacterName?: string | null): string {
  return identityOrDescriptionLines(character, userCharacterName).join('\n').trimEnd();
}

function withCard(lead: string, card: string): string {
  return card ? `${lead}\n\n${card}` : lead;
}

/**
 * "Revealed": the room watched it happen.
 *
 * - put-on: W assumes the disguise and goes about as P (P's card).
 * - take-off: P casts it off and stands revealed as W (W's card).
 * - change: both sentences, in that order (the new disguise's card).
 */
export function buildDisguiseRevealContent(input: {
  change: Exclude<DisguiseChange, 'arrival'>;
  wearerName: string;
  /** The disguise coming off (take-off, change). */
  previousName?: string | null;
  /** Who the room now sees: the new disguise (put-on, change) or the wearer (take-off). */
  arriving: OutwardCharacter;
  userCharacterName?: string | null;
}): Voicings {
  const { change, wearerName, previousName, arriving, userCharacterName } = input;
  const card = cardBlock(arriving, userCharacterName);
  const offPersona = `The Host begs the company's attention: ${previousName} casts off the disguise and stands revealed as ${wearerName}.`;
  const offOpaque = `${previousName} has removed a disguise and is revealed to be ${wearerName}. ${previousName} was ${wearerName} all along.`;
  const onPersona = `The Host begs the company's attention: ${wearerName} has assumed a disguise before your very eyes, and shall go about as ${arriving.name} until further notice.`;
  const onOpaque = `${wearerName} has put on a disguise in front of everyone present and now appears as ${arriving.name}. Everyone here knows that ${arriving.name} is ${wearerName}.`;
  if (change === 'take-off') {
    return { content: withCard(offPersona, card), opaqueContent: withCard(offOpaque, card) };
  }
  const personaCard = card ? `As ${arriving.name} appears:\n\n${card}` : '';
  if (change === 'put-on') {
    return { content: withCard(onPersona, personaCard), opaqueContent: withCard(onOpaque, card) };
  }
  return {
    content: withCard(`${offPersona}\n\n${onPersona}`, personaCard),
    opaqueContent: withCard(`${offOpaque} ${onOpaque}`, card),
  };
}

// ---------------------------------------------------------------------------
// Private notes
// ---------------------------------------------------------------------------

/** The note to the wearer: why the Host just said what it said. */
export function buildWearerNote(input: {
  change: DisguiseChange;
  wearerName: string;
  /** The disguise now worn (put-on, change, arrival), or null (take-off). */
  disguiseName: string | null;
  /** The disguise coming off (take-off, change). */
  previousName?: string | null;
  announcement: DisguiseAnnouncement;
  /** Whether everyone present is in on it (an arrival or a covert put-on with "everyone"). */
  everyoneKnows?: boolean;
}): Voicings {
  const { change, wearerName: w, disguiseName: p, previousName, announcement } = input;
  if (change === 'take-off') {
    const tail = {
      swap: { persona: `They believe ${previousName} has gone and ${w} has come in.`, opaque: `The others believe ${previousName} left and ${w} arrived.` },
      reveal: { persona: 'They watched you unmask.', opaque: 'Everyone present watched you remove it.' },
      none: { persona: 'Nothing was said to the room.', opaque: 'Nothing was announced to the others.' },
      arrival: { persona: 'Nothing was said to the room.', opaque: 'Nothing was announced to the others.' },
    }[announcement];
    return {
      content: `The Host murmurs to ${w} alone: the disguise is off. To the room you are ${w} again. ${tail.persona}`,
      opaqueContent: `You are no longer disguised; you appear as yourself, ${w}. ${tail.opaque}`,
    };
  }
  if (change === 'arrival') {
    const knows = input.everyoneKnows === true;
    return {
      content: `The Host murmurs to ${w} alone: you arrive in disguise. To the room you are ${p}. ${knows ? 'They know perfectly well who you are.' : `They know you only as ${p}.`}`,
      opaqueContent: `You are disguised as ${p}. ${knows ? 'Everyone present knows who you are.' : `The others know you only as ${p}.`}`,
    };
  }
  const lead = change === 'change'
    ? `The Host murmurs to ${w} alone: you have changed disguises. To the room you are ${p} now.`
    : `The Host murmurs to ${w} alone: the disguise is on. To the room you are ${p} now.`;
  const opaqueLead = `You are now disguised as ${p}.`;
  const leaving = change === 'change' ? previousName : w;
  const tail = {
    swap: { persona: `They believe ${leaving} has gone and a stranger has come in.`, opaque: `The others believe ${leaving} left and a stranger arrived.` },
    reveal: { persona: 'They watched you put it on, and know perfectly well who you are.', opaque: 'Everyone present watched you put it on and knows who you are.' },
    none: { persona: 'Nothing was said to the room.', opaque: 'Nothing was announced to the others.' },
    arrival: { persona: 'Nothing was said to the room.', opaque: 'Nothing was announced to the others.' },
  }[announcement];
  return { content: `${lead} ${tail.persona}`, opaqueContent: `${opaqueLead} ${tail.opaque}` };
}

/** The note to a seat let in on a covert disguise. */
export function buildLetInNote(input: {
  knowerName: string;
  disguiseName: string;
  wearerName: string;
  /** Everyone present is in on it. */
  everyoneKnows: boolean;
}): Voicings {
  const { knowerName: k, disguiseName: p, wearerName: w, everyoneKnows } = input;
  return everyoneKnows
    ? {
        content: `The Host murmurs to ${k} alone: ${p} is ${w}, in disguise. Everyone present knows.`,
        opaqueContent: `${p} is ${w} in disguise. Everyone present knows this.`,
      }
    : {
        content: `The Host murmurs to ${k} alone: ${p} is ${w}, in disguise. The others do not know.`,
        opaqueContent: `${p} is ${w} in disguise. The others present do not know this.`,
      };
}

// ---------------------------------------------------------------------------
// Posting
// ---------------------------------------------------------------------------

/** One private note: a Host whisper to these seats. */
export function postDisguiseNote(chatId: string, voicings: Voicings, targetParticipantIds: string[]): Promise<MessageEvent | null> {
  if (targetParticipantIds.length === 0) return Promise.resolve(null);
  logger.debug('[HostNotification] Posting a disguise note', {
    context: 'host-notifications',
    chatId,
    targets: targetParticipantIds.length,
  });
  return postHostMessageWithTargets(chatId, voicings.content, voicings.opaqueContent, HOST_KIND_DISGUISE_NOTE, targetParticipantIds);
}

/**
 * The public row for a change, or null for "not a word". Never throws;
 * returns the posted message so the caller can record its id on the ledger
 * row and surface it live.
 */
export async function postHostDisguiseAnnouncement(input: {
  chatId: string;
  announcement: DisguiseAnnouncement;
  voicings: Voicings | null;
}): Promise<MessageEvent | null> {
  const { chatId, announcement, voicings } = input;
  if (!voicings || announcement === 'none' || announcement === 'arrival') return null;
  const kind = announcement === 'reveal' ? HOST_KIND_DISGUISE_REVEAL : HOST_KIND_DISGUISE_SWAP;
  logger.debug('[HostNotification] Posting a disguise announcement', { context: 'host-notifications', chatId, kind });
  return postHostMessageWithTargets(chatId, voicings.content, voicings.opaqueContent, kind, null);
}

// ---------------------------------------------------------------------------
// Those who learn the truth remember it
// ---------------------------------------------------------------------------

/**
 * Queue the memory each learning character forms of who was under the disguise.
 * A job admits it, because it has to be embedded and the provider may be down:
 * the change of face neither waits for that nor fails by it. Never throws; a
 * job that could not be queued is a `warn`.
 */
export async function queueRevealMemories(input: Parameters<typeof revealMemoryRequest>[0]): Promise<void> {
  const request = revealMemoryRequest(input);
  if (!request) return;
  try {
    // Imported lazily: the queue drags in the job processor, which nothing
    // else here needs.
    const { enqueueDisguiseRevealMemories } = await import('@/lib/background-jobs/queue-service');
    const jobId = await enqueueDisguiseRevealMemories(request);
    logger.debug('[HostNotification] Queued the memories of an unmasking', {
      context: 'host-notifications',
      chatId: request.chatId,
      jobId,
      learners: request.learnerIds.length,
    });
  } catch (error) {
    logger.warn('[HostNotification] Could not queue the memories of an unmasking; the change of face stands', {
      context: 'host-notifications',
      chatId: request.chatId,
      learners: request.learnerIds.length,
      error: getErrorMessage(error),
    });
  }
}
