/**
 * Writer of the notes on work that was reported as done and was not saved.
 *
 * A character's tool answers at once in a background turn, and its writes are made at
 * the end of the turn. When the store they go to was frozen in between, they are left
 * out (`lib/background-jobs/host/undone-work.ts`), and the member of the Staff whose
 * department it is says so: Suparṇā for a letter, Aurora for a garment, Pascal for an
 * object or a custom tool's effect, Prospero for saved state, the Librarian for a
 * change to a document store that has no note of her own.
 *
 * Both bodies state the same facts: what was not done, and why: the place takes no change
 * now, or the name of a document that a custom tool files, or of a letter, was taken.
 * `content` is the persona's; `opaqueContent` is the plain one that a model reads in a
 * chat with an opaque character. Neither names a store or a path, which a character
 * may have no way into, nor what shut the store (its owner may be archived), but for the operator's own note on a document that is closed to
 * characters ({@link postClosedDocumentNotes}). The kind is the Librarian's `edit-refused`.
 *
 * Errors never propagate.
 */

import { randomUUID } from 'node:crypto';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { readEach } from '@/lib/database/repositories/read-each';
import { getErrorMessage } from '@/lib/error-utils';
import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import type { MessageEvent } from '@/lib/schemas/types';

const CONTEXT = 'undone-notifications';

/** The `systemKind` of a note that something announced was not saved. */
export const NOT_SAVED_KIND = 'edit-refused';

export type UndoneKind = 'letter' | 'garment' | 'object' | 'effect' | 'state' | 'document' | 'other';

/** What was not done: names, and whether there was more than what has a name. */
export interface UndoneFacts {
  /** To whom the letters were addressed. */
  letters: readonly string[];
  /** To whom those were that another letter kept out, having the same file name. */
  collided: readonly string[];
  /** Items that do not exist. */
  notMade: readonly string[];
  /** Items that are still with their giver. */
  notGiven: readonly string[];
  /** Items that are as they were. */
  notChanged: readonly string[];
  more: boolean;
  /** One or more documents of a custom tool's, because other files had the names drawn for it. */
  unfiled: boolean;
}

/** How many names a note gives before it counts the rest. */
const NAMED = 5;

function joined(names: readonly string[]): string {
  const once = [...new Set(names)];
  const shown = once.slice(0, NAMED);
  if (once.length > NAMED) return `${shown.join(', ')} and ${once.length - NAMED} more`;
  return shown.length < 2 ? shown.join('') : `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}

const quoted = (names: readonly string[]): string => joined(names.map((name) => `"${name}"`));
const severalOf = (names: readonly string[]): boolean => new Set(names).size > 1;

/** Why what a custom tool files was not filed, where its store takes writes: one document or several. It names nothing. */
export const FILED_NAME_TAKEN = {
  content: 'Every label drawn was already upon another file, and the house does not paste one label over another.',
  opaque: 'Each name that was drawn was already taken by another file, and nothing was written over.',
} as const;

/** Why a letter was not delivered, where the postbox takes letters. */
export const LETTER_NAME_TAKEN = {
  content: 'Another letter in the same hand had come to rest upon that very perch in that very instant, and she does not set one letter down upon another. Pray post it anew.',
  opaque: 'Another letter from the same sender arrived there at the same moment under the same file name, and nothing was written over. The letter can be sent again.',
} as const;

/** What is said of the part of the work that has no name. */
const REST: Record<UndoneKind, string> = {
  letter: 'a letter was not delivered',
  garment: 'a change to a wardrobe was not made',
  object: 'a change to an inventory was not made',
  effect: 'a change that a custom tool was to make to what is kept (saved state, a fact sheet, an object or a filed document) was not made',
  state: 'the change to the saved state was not made',
  document: 'a change to a document store was not made',
  other: 'something that a tool was to store was not stored',
};

/** The facts, as the plain clauses both bodies have. */
export function undoneClauses(kind: UndoneKind, facts: UndoneFacts): string[] {
  const { notMade, notGiven, notChanged, more, unfiled } = facts;
  const letters = [...facts.letters, ...facts.collided];
  const nobodyHasIt = (many: boolean) => {
    const it = many ? 'them' : 'it';
    return kind === 'garment' ? `nobody owns or wears ${it}` : `nobody has ${it}`;
  };
  return [
    ...(letters.length > 0 ? [letters.length > 1
      ? `${letters.length} letters, to ${joined(letters)}, were not delivered`
      : `the letter to ${letters[0]} was not delivered`] : []),
    ...(notMade.length > 0 ? [`${quoted(notMade)} ${severalOf(notMade) ? 'were' : 'was'} not made, and ${nobodyHasIt(severalOf(notMade))}`] : []),
    ...(notGiven.length > 0 ? [severalOf(notGiven)
      ? `${quoted(notGiven)} were not handed over and are still with the one who had them`
      : `${quoted(notGiven)} was not handed over and is still with the one who had it`] : []),
    ...(notChanged.length > 0 ? [`the change to ${quoted(notChanged)} was not saved`] : []),
    ...(more ? [REST[kind]] : []),
    ...(unfiled ? ['one or more documents that a custom tool was to file were not filed'] : []),
  ];
}

/** Whether a place that took no change is a reason; a document's name alone is another. */
const placeWasShut = ({ letters, notMade, notGiven, notChanged, more }: UndoneFacts): boolean =>
  more || [letters, notMade, notGiven, notChanged].some((names) => names.length > 0);

/** The plain body. */
export function buildUndoneOpaqueContent(kind: UndoneKind, facts: UndoneFacts): string {
  const shut = placeWasShut(facts);
  return [
    `Not done: ${undoneClauses(kind, facts).join('; ')}.`,
    ...(shut ? [`The place where ${facts.unfiled ? 'the first' : 'this'} is kept stopped taking changes before the turn was saved; its owner can see the reason in the Scriptorium.`] : []),
    ...(facts.unfiled ? [FILED_NAME_TAKEN.opaque] : []),
    ...(facts.collided.length > 0 ? [LETTER_NAME_TAKEN.opaque] : []),
    'Anything said earlier in this chat to the contrary is wrong.',
    ...(shut ? ['Do not try again until it can be changed again.'] : []),
  ].join(' ');
}

const VOICE: Record<UndoneKind, { sender: NonNullable<MessageEvent['systemSender']>; opening: string; closing: string }> = {
  letter: {
    sender: 'suparna',
    opening: 'Suparṇā returns from her round with a satchel less empty than she could wish, and must report that',
    closing: 'The postbox had been sealed by the time she alighted, and not even an eagle of her standing may push a letter through a sealed slot. Pray post it anew when the seal is off.',
  },
  garment: {
    sender: 'aurora',
    opening: 'Aurora lowers her pins with a sigh, for it transpires that',
    closing: 'The wardrobe was locked before the last stitch was in, and nothing may be hung there until its doors are opened again.',
  },
  object: {
    sender: 'pascal',
    opening: 'Pascal begs the table\'s pardon and corrects the book:',
    closing: 'The cabinet was locked before the entry could be made, and the house enters nothing in a cabinet it cannot open.',
  },
  effect: {
    sender: 'pascal',
    opening: 'Pascal begs the table\'s pardon. The dice fell as they fell, but',
    closing: 'The cabinet was locked before the entry could be made, and the house enters nothing in a cabinet it cannot open.',
  },
  state: {
    sender: 'prospero',
    opening: 'Prospero closes his ledger with an apologetic cough:',
    closing: 'That page was closed before the ink could be applied, and it reads precisely as it did before.',
  },
  document: {
    sender: 'librarian',
    opening: 'The Librarian regrets to report that',
    closing: 'That wing of the library was closed in the interval, and no pen is admitted while the shutters are down.',
  },
  other: {
    sender: 'prospero',
    opening: 'Prospero closes his ledger with an apologetic cough:',
    closing: 'The shelf it was meant for was closed before it could be set down there.',
  },
};

/** The persona's body. */
export function buildUndoneContent(kind: UndoneKind, facts: UndoneFacts): string {
  const { opening, closing } = VOICE[kind];
  return [
    `${opening} ${undoneClauses(kind, facts).join('; ')}.`,
    ...(placeWasShut(facts) ? [closing] : []),
    ...(facts.unfiled ? [FILED_NAME_TAKEN.content] : []),
    ...(facts.collided.length > 0 ? [LETTER_NAME_TAKEN.content] : []),
  ].join(' ');
}

export interface UndoneWorkNote {
  chatId: string;
  kind: UndoneKind;
  facts: UndoneFacts;
  /** The seats that had read that it was done; null for the room. */
  targetParticipantIds: string[] | null;
}

/** Post a note. Null when it could not be, which is logged; never throws. */
async function post(
  chatId: string, kind: string,
  { sender, content, opaqueContent, to }: { sender: NonNullable<MessageEvent['systemSender']>; content: string; opaqueContent: string; to: string[] | null },
): Promise<MessageEvent | null> {
  try {
    const { chats } = getRepositories();
    if (!(await chats.findById(chatId))) {
      logger.debug('A note on work that was not saved has no chat', { context: CONTEXT, chatId, kind });
      return null;
    }
    const message: MessageEvent = {
      type: 'message',
      id: randomUUID(),
      role: 'ASSISTANT',
      content,
      opaqueContent,
      attachments: [],
      createdAt: new Date().toISOString(),
      participantId: null,
      systemSender: sender,
      systemKind: NOT_SAVED_KIND,
      targetParticipantIds: to?.length ? to : null,
    };
    await chats.addMessage(chatId, message);
    logger.info('Posted a note on work that was not saved', { context: CONTEXT, chatId, messageId: message.id, kind, whispered: !!message.targetParticipantIds });
    return message;
  } catch (error) {
    logger.error('Could not post a note on work that was not saved', { context: CONTEXT, chatId, kind, error: getErrorMessage(error) });
    return null;
  }
}

/** Post the note. Null when it could not be, which is logged; never throws. */
export function postUndoneWorkNote({ chatId, kind, facts, targetParticipantIds }: UndoneWorkNote): Promise<MessageEvent | null> {
  return post(chatId, kind, {
    sender: VOICE[kind].sender,
    content: buildUndoneContent(kind, facts),
    opaqueContent: buildUndoneOpaqueContent(kind, facts),
    to: targetParticipantIds,
  });
}

/** A change to a document closed to characters that was not made. */
export interface ClosedDocument {
  mountPointId: string;
  relativePath: string;
  /** Its store takes no write; else the document, or what is at its path, had changed. */
  shut: boolean;
}

/** For a character, who learns neither what shut the store nor that anyone is archived. */
const SHUT_FOR_A_CHARACTER = {
  content: 'That wing was closed before the pen could touch the page.',
  opaque: 'The place where it is kept stopped taking changes before the turn was saved; its owner can see the reason in the Scriptorium.',
} as const;

const CLOSED_WHY = {
  shut: {
    content: 'That wing was frozen, or in the hands of the converters, or its owner gone to the archive, before the pen could touch the page.',
    opaque: 'The document store it is in stopped taking changes before the turn was saved: it was frozen, is being converted, or belongs to a character who was archived.',
  },
  changed: {
    content: 'Another hand had been there in the interval, and a librarian does not scribble over fresh ink.',
    opaque: 'The document had been changed, moved or deleted in the meantime, or another file had its path.',
  },
} as const;

/**
 * Tell of changes to documents that are closed to characters. The operator, and
 * nobody else, reads which files they were; each caller reads that a change of its own
 * was not saved, and neither the file nor that it is closed. One note to the operator
 * for each reason, and one to each caller.
 */
export async function postClosedDocumentNotes(
  { chatId, documents, callerIds }: { chatId: string; documents: readonly ClosedDocument[]; callerIds: ReadonlyArray<string | null> },
): Promise<void> {
  // A store that cannot be read is left out of the note, and its files are named without it.
  const { rows: stores } = await readEach(documents.map(({ mountPointId }) => mountPointId), (id) => getRepositories().docMountPoints.findById(id));
  const reasons = new Set(documents.map(({ shut }) => (shut ? 'shut' : 'changed') as keyof typeof CLOSED_WHY));
  for (const reason of reasons) {
    const files = documents.filter(({ shut }) => shut === (reason === 'shut'))
      .map(({ mountPointId, relativePath }) => `"${relativePath}"${stores.has(mountPointId) ? ` in "${stores.get(mountPointId)!.name}"` : ''}`);
    await post(chatId, 'closed-document', {
      sender: 'librarian',
      content: `A word in your private ear from the Librarian: the work that a tool lately reported done upon ${joined(files)} was never, in the event, bound in. ${CLOSED_WHY[reason].content} No character has been told which volume it was, for it is closed to them.`,
      opaqueContent: `Not done: a tool's change to ${joined(files)} was not saved. ${CLOSED_WHY[reason].opaque} No character is told which file it was, because it is closed to characters.`,
      to: [SINGLE_USER_ID],
    });
  }
  const [shut, { changed }] = [SHUT_FOR_A_CHARACTER, CLOSED_WHY];
  const why = reasons.size === 1 ? { shut, changed }[[...reasons][0]] : { content: `${shut.content} ${changed.content}`, opaque: `${shut.opaque} Or: ${changed.opaque}` };
  for (const callerId of new Set(callerIds)) {
    if (callerId === null) continue;
    await post(chatId, 'closed-document', {
      sender: 'librarian',
      content: `The Librarian murmurs, with regret, that a change you lately made to a document was never, in the event, bound in. ${why.content}`,
      opaqueContent: `Not done: a change that you made to a document with a tool was not saved. ${why.opaque} Anything said earlier in this chat to the contrary is wrong. Do not try again in this turn.`,
      to: [callerId],
    });
  }
}
