/**
 * Which chat messages a search and replace may rewrite, and what each becomes.
 *
 * One rule for every surface, so a preview and the write behind it cannot
 * disagree about which rows count:
 *
 *  - only `message` events spoken as USER or ASSISTANT are rewritten. A TOOL
 *    row's content is a JSON record of a tool call, and a SYSTEM row is
 *    plumbing; neither is prose.
 *  - a row with a `systemSender` is a **staff** line (the Host, the Librarian,
 *    Aurora and the rest); every other row is **spoken**. They are separate
 *    classes because the operator may want one rewritten and not the other.
 *  - a staff line keeps a persona-free twin in `opaqueContent`, which is what
 *    a model is shown when the persona is hidden. Both are rewritten together.
 *
 * Pure: no I/O.
 *
 * @module search-replace/message-plan
 */

import type { ChatEvent, MessageEvent } from '@/lib/schemas/types';
import { getErrorMessage } from '@/lib/error-utils';
import type { MatchExcerpt, TextMatcher } from './text-matcher';

export type MessageReplaceClass = 'spoken' | 'staff';

/**
 * How many messages of one chat a pass reads or rewrites before it lets the
 * event loop turn. Planning is pure work and every read and write is a
 * synchronous SQLite call, so a pass that never yields inside a chat holds the
 * whole server until a very large chat is done.
 */
export const MESSAGES_PER_TURN = 50;

export const MESSAGE_REPLACE_CLASSES: readonly MessageReplaceClass[] = ['spoken', 'staff'];

/** The class a row belongs to, or null when search and replace leaves it alone. */
export function messageReplaceClass(event: ChatEvent): MessageReplaceClass | null {
  if (event.type !== 'message') return null;
  const message = event as MessageEvent;
  if (message.role !== 'USER' && message.role !== 'ASSISTANT') return null;
  return message.systemSender ? 'staff' : 'spoken';
}

/** What a replace would do to one message. */
export interface MessageReplacement {
  messageId: string;
  class: MessageReplaceClass;
  /** The fields to write. */
  patch: { content?: string; opaqueContent?: string };
  /** Occurrences replaced across the patched fields. */
  occurrences: number;
  /** A few occurrences from `content` (or from `opaqueContent` when only it matched). */
  excerpts: MatchExcerpt[];
}

/**
 * The rewrite of one message, or null when the row is not of a wanted class
 * or does not hold the term.
 */
export function planMessageReplacement(
  event: ChatEvent,
  matcher: TextMatcher,
  classes: readonly MessageReplaceClass[] = MESSAGE_REPLACE_CLASSES,
  excerptLimit = 0,
): MessageReplacement | null {
  const messageClass = messageReplaceClass(event);
  if (!messageClass || !classes.includes(messageClass)) return null;
  const message = event as MessageEvent;

  const patch: MessageReplacement['patch'] = {};
  let occurrences = 0;
  let excerpts: MatchExcerpt[] = [];

  const content = matcher.replace(message.content ?? '');
  if (content.count > 0) {
    patch.content = content.text;
    occurrences += content.count;
    excerpts = matcher.excerpts(message.content, excerptLimit);
  }

  if (messageClass === 'staff' && typeof message.opaqueContent === 'string') {
    const opaque = matcher.replace(message.opaqueContent);
    if (opaque.count > 0) {
      patch.opaqueContent = opaque.text;
      occurrences += opaque.count;
      if (excerpts.length === 0) excerpts = matcher.excerpts(message.opaqueContent, excerptLimit);
    }
  }

  return occurrences > 0 ? { messageId: message.id, class: messageClass, patch, occurrences, excerpts } : null;
}

/** Per-class totals of a replace over one chat's messages. */
export type MessageReplaceCounts = Record<MessageReplaceClass, { messages: number; occurrences: number }>;

export function emptyMessageReplaceCounts(): MessageReplaceCounts {
  return { spoken: { messages: 0, occurrences: 0 }, staff: { messages: 0, occurrences: 0 } };
}

/** Messages rewritten, both classes together. */
export function countMessagesReplaced(counts: MessageReplaceCounts): number {
  return counts.spoken.messages + counts.staff.messages;
}

/**
 * A replace over one chat's messages that failed after some rows were already
 * written (#1078). Those rows keep their new text, so whoever catches this
 * still owes them what a finished replace gets: the archive render, and a
 * place in the run's counts. It speaks with the original error's message and
 * keeps that error as its `cause`.
 */
export class PartialMessageReplaceError extends Error {
  /** Whether a render of the conversation archive was queued for the rows already written. */
  renderQueued = false;

  constructor(
    cause: unknown,
    /** What was written before the failure. */
    readonly counts: MessageReplaceCounts,
  ) {
    super(getErrorMessage(cause), { cause });
    this.name = 'PartialMessageReplaceError';
  }

  /** Messages rewritten before the failure, both classes together. */
  get messagesUpdated(): number {
    return countMessagesReplaced(this.counts);
  }
}

/**
 * What a failure line adds, after the error's own text, when some of the
 * chat's messages were already rewritten; empty for any other error.
 */
export function partialReplaceNote(error: unknown): string {
  if (!(error instanceof PartialMessageReplaceError)) return '';
  const count = error.messagesUpdated;
  return ` (${count} ${count === 1 ? 'message' : 'messages'} in this chat had already been changed)`;
}
