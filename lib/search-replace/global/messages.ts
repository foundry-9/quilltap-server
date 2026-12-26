/**
 * Search & Replace over chat messages: what was spoken, and the staff's lines.
 *
 * One pass over each chat answers for both classes. Which rows count and what
 * they become is `planMessageReplacement`; the write is
 * `replaceInChatMessages`, which also queues the archive render that brings a
 * changed chat's chunks and embeddings up to date.
 *
 * @module search-replace/global/messages
 */

import { getRepositories } from '@/lib/repositories/factory';
import { logger } from '@/lib/logger';
import type { ChatMetadata } from '@/lib/schemas/types';
import { yieldToEventLoop } from '@/lib/utils/sleep';
import {
  MESSAGES_PER_TURN,
  PartialMessageReplaceError,
  partialReplaceNote,
  planMessageReplacement,
  type MessageReplaceClass,
  type MessageReplaceCounts,
} from '../message-plan';
import { publicErrorMessage } from '@/lib/public-error-text';
import { replaceInChatMessages } from '../replace-chat-messages';
import type { ReplaceTargetId } from '../targets';
import type { TargetOutcome, TargetPreview } from '../types';
import { chatLabel, listReplaceableChats } from './chats';
import {
  errorText,
  OutcomeTally,
  PreviewTally,
  type ProgressReporter,
  type ReplaceRun,
  type ReplaceTargetHandler,
} from './handler';

const log = logger.child({ module: 'search-replace:global:messages' });

type MessageTargetId = 'messages' | 'staff-messages';

const IDS = ['messages', 'staff-messages'] as const satisfies readonly MessageTargetId[];

const CLASS_OF: Record<MessageTargetId, MessageReplaceClass> = {
  messages: 'spoken',
  'staff-messages': 'staff',
};

const TARGET_OF: Record<MessageReplaceClass, MessageTargetId> = {
  spoken: 'messages',
  staff: 'staff-messages',
};

function wantedIds(wanted: ReadonlySet<ReplaceTargetId>): MessageTargetId[] {
  return IDS.filter((id) => wanted.has(id));
}

/**
 * The chats worth reading: those the index says hold the term, when the
 * matcher has text a case-folding scan can narrow by; every chat otherwise.
 */
async function candidateChats(run: ReplaceRun): Promise<ChatMetadata[]> {
  const chats = await listReplaceableChats();
  const prefilter = run.matcher.prefilterText;
  if (prefilter === null) {
    log.debug('No prefilter for this term; reading every chat', { chats: chats.length });
    return chats;
  }
  const holding = new Set(await getRepositories().chats.findChatIdsWithMessageText(prefilter));
  const candidates = chats.filter((chat) => holding.has(chat.id));
  log.debug('Narrowed the chats to read', { chats: chats.length, candidates: candidates.length });
  return candidates;
}

export const messagesHandler: ReplaceTargetHandler<MessageTargetId> = {
  ids: IDS,

  async scan(run, wanted): Promise<TargetPreview[]> {
    const ids = wantedIds(wanted);
    const classes = ids.map((id) => CLASS_OF[id]);
    const tallies = new Map(ids.map((id) => [id, new PreviewTally(id)]));
    const repos = getRepositories();

    for (const chat of await candidateChats(run)) {
      // Every read here is a synchronous SQLite call: let the server answer others between chats.
      await yieldToEventLoop();
      const location = chatLabel(chat);
      const events = await repos.chats.getMessages(chat.id);
      for (const [i, event] of events.entries()) {
        // And within a very large one.
        if (i > 0 && i % MESSAGES_PER_TURN === 0) await yieldToEventLoop();
        const plan = planMessageReplacement(event, run.matcher, classes, 1);
        if (!plan) continue;
        const tally = tallies.get(TARGET_OF[plan.class]);
        if (!tally) continue;
        tally.add(
          plan.occurrences,
          tally.samplesWanted > 0 ? plan.excerpts.map((excerpt) => ({ location, excerpt })) : [],
        );
      }
    }
    return ids.map((id) => tallies.get(id)!.done());
  },

  async apply(run, wanted, report: ProgressReporter): Promise<TargetOutcome[]> {
    const ids = wantedIds(wanted);
    const classes = ids.map((id) => CLASS_OF[id]);
    const tallies = new Map(ids.map((id) => [id, new OutcomeTally(id)]));
    const chats = await candidateChats(run);

    const credit = (changed: { counts: MessageReplaceCounts; renderQueued: boolean }): void => {
      // One render of the chat is queued however many classes changed in
      // it, so it is credited once, to the first (#442).
      let renderCredited = !changed.renderQueued;
      for (const id of ids) {
        const counts = changed.counts[CLASS_OF[id]];
        if (counts.messages === 0) continue;
        tallies.get(id)!.changedMany(counts.messages, counts.occurrences, {
          queued: renderCredited ? 0 : 1,
        });
        renderCredited = true;
      }
    };

    for (let i = 0; i < chats.length; i++) {
      // A chat's read and writes are synchronous SQLite calls, so without this
      // the whole pass runs in microtasks: the server answers nobody, and a
      // Stop request cannot arrive, until it ends.
      await yieldToEventLoop();
      if (run.stopRequested()) {
        log.debug('Stopped before the next chat', { done: i, chats: chats.length });
        break;
      }
      const chat = chats[i];
      try {
        credit(await replaceInChatMessages(chat.id, run.matcher, classes));
      } catch (error) {
        // The rows written before the failure stay written, so they count (#1078).
        const partial = error instanceof PartialMessageReplaceError ? error : null;
        if (partial) credit(partial);
        const message = `${chatLabel(chat)}: ${publicErrorMessage(error)}${partialReplaceNote(error)}`;
        log.error('Could not replace text in a chat\'s messages', {
          chatId: chat.id,
          messagesUpdated: partial?.messagesUpdated ?? 0,
          error: errorText(error),
        });
        for (const id of ids) tallies.get(id)!.fail(message);
      }
      report(ids[0], i + 1, chats.length);
    }
    return ids.map((id) => tallies.get(id)!.done());
  },
};
