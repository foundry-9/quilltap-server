/**
 * Search & Replace over what a chat keeps about itself: its title and its
 * running summary.
 *
 * A title is a column on the chat row. A summary is written only by
 * `lib/chat/context-summary.ts`, so its rewrite is `rewriteContextSummary`,
 * which also refreshes the copy in each participant's vault.
 *
 * @module search-replace/global/chat-rows
 */

import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { getRepositories } from '@/lib/repositories/factory';
import { rewriteContextSummary } from '@/lib/chat/context-summary';
import { isScenarioSeededSummary } from '@/lib/chat/scenario-seeded-summary';
import { logger } from '@/lib/logger';
import { forEachRow } from '@/lib/utils/for-each-row';
import type { ReplaceTargetId } from '../targets';
import type { TargetOutcome, TargetPreview } from '../types';
import { untilStopped } from '../until-stopped';
import { chatLabel, listReplaceableChats } from './chats';
import {
  errorText,
  OutcomeTally,
  PreviewTally,
  type ProgressReporter,
  type ReplaceRun,
  type ReplaceTargetHandler,
} from './handler';

const log = logger.child({ module: 'search-replace:global:chat-rows' });

type ChatRowTargetId = 'chat-titles' | 'summaries';

const IDS = ['chat-titles', 'summaries'] as const satisfies readonly ChatRowTargetId[];

function wantedIds(wanted: ReadonlySet<ReplaceTargetId>): ChatRowTargetId[] {
  return IDS.filter((id) => wanted.has(id));
}

export const chatRowsHandler: ReplaceTargetHandler<ChatRowTargetId> = {
  ids: IDS,

  async scan(run: ReplaceRun, wanted): Promise<TargetPreview[]> {
    const ids = wantedIds(wanted);
    const titles = new PreviewTally('chat-titles');
    const summaries = new PreviewTally('summaries');

    await forEachRow(await listReplaceableChats(), (chat) => {
      const location = chatLabel(chat);
      if (wanted.has('chat-titles')) {
        const count = run.matcher.count(chat.title);
        if (count > 0) {
          titles.add(count, run.matcher.excerpts(chat.title, 1).map((excerpt) => ({ location, excerpt })));
        }
      }
      if (wanted.has('summaries') && chat.contextSummary && !isScenarioSeededSummary(chat)) {
        const count = run.matcher.count(chat.contextSummary);
        if (count > 0) {
          summaries.add(
            count,
            run.matcher.excerpts(chat.contextSummary, 1).map((excerpt) => ({ location, excerpt })),
          );
        }
      }
    });
    return ids.map((id) => (id === 'chat-titles' ? titles : summaries).done());
  },

  async apply(run: ReplaceRun, wanted, report: ProgressReporter): Promise<TargetOutcome[]> {
    const ids = wantedIds(wanted);
    const titles = new OutcomeTally('chat-titles');
    const summaries = new OutcomeTally('summaries');
    const repos = getRepositories();
    const chats = await listReplaceableChats();

    const done = await forEachRow(untilStopped(chats, run.stopRequested), async (chat, i) => {
      // The title first: the summary's copy in each vault is filed under it.
      if (wanted.has('chat-titles') && run.matcher.count(chat.title ?? '') > 0) {
        try {
          // Read again: the chat may have been renamed since the list was read.
          // One that cannot be read has not gone.
          const current = await withStrictRepositoryFailures(() => repos.chats.findById(chat.id));
          const title = run.matcher.replace(current?.title ?? '');
          // Null says that the chat has gone since.
          if (title.count > 0 && (await repos.chats.update(chat.id, { title: title.text })) !== null) {
            titles.changed(title.count);
            log.debug('Replaced text in a chat title', { chatId: chat.id, occurrences: title.count });
          }
        } catch (error) {
          titles.fail(`${chatLabel(chat)}: ${errorText(error)}`);
          log.error('Could not replace text in a chat title', { chatId: chat.id, error: errorText(error) });
        }
      }

      if (wanted.has('summaries') && chat.contextSummary && run.matcher.count(chat.contextSummary) > 0) {
        try {
          let occurrences = 0;
          const rewritten = await rewriteContextSummary(chat.id, (summary) => {
            const replaced = run.matcher.replace(summary);
            occurrences = replaced.count;
            return replaced.text;
          });
          if (rewritten) summaries.changed(occurrences, { queued: 1 });
        } catch (error) {
          summaries.fail(`${chatLabel(chat)}: ${errorText(error)}`);
          log.error('Could not replace text in a chat summary', { chatId: chat.id, error: errorText(error) });
        }
      }

      report(ids[0], i + 1, chats.length);
    });
    if (done < chats.length) log.debug('Stopped before the next chat', { done, chats: chats.length });
    return ids.map((id) => (id === 'chat-titles' ? titles : summaries).done());
  },
};
