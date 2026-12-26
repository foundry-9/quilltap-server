/**
 * Regenerate Conversation Summaries — Backfill Job Handler
 *
 * The HTTP endpoint POST /api/v1/system/conversation-summaries?action=regenerate
 * enqueues exactly one of these and returns immediately. This handler then walks
 * every chat the user owns that carries a context summary and re-mirrors that
 * summary into the participant characters' vaults under "Conversation Summaries/"
 * — a backfill for the files the Commonplace Book's relevant-conversations
 * retrieval depends on, and a repair after the summary format changes. A
 * character without access to the history the summary covers is left out, and
 * the copy it had is removed (#1024).
 *
 * The list of chats is read once, and the run can be long, so only the ids are
 * taken from it: each chat's summary is read again as it is copied
 * (`remirrorContextSummary`), in one step in the parent. One withdrawn since
 * then is not put back, and a newer one is not overwritten (#1102).
 *
 * The work is idempotent (the bridge replaces a conversation's prior file by
 * its frontmatter UUID) and best-effort per chat: one bad chat never aborts the
 * rest. The copies are written by the parent over host-RPC, so the documents
 * commit on the RW connection like every other fold write.
 */

import { BackgroundJob } from '@/lib/schemas/types';
import { getRepositories } from '@/lib/repositories/factory';
import { remirrorContextSummary } from '@/lib/chat/context-summary';
import { logger } from '@/lib/logger';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getErrorMessage } from '@/lib/error-utils';

export async function handleRegenerateConversationSummaries(job: BackgroundJob): Promise<void> {
  const repos = getRepositories();

  const userChats = await repos.chats.findAll();
  const summarized = userChats.filter(
    (c) => typeof c.contextSummary === 'string' && c.contextSummary.trim().length > 0,
  );

  let mirrored = 0;
  let withheldCopies = 0;
  let noLongerSummarized = 0;
  let failed = 0;

  for (const chat of summarized) {
    try {
      if (chat.participants.length === 0) continue;

      const { mirrored: copied, written, withheld } = await remirrorContextSummary(chat.id);
      if (!copied) {
        noLongerSummarized++;
        logger.debug('[RegenerateConversationSummaries] Nothing to copy any more; skipped', {
          jobId: job.id,
          chatId: chat.id,
        });
        continue;
      }
      if (written > 0) mirrored++;
      withheldCopies += withheld;
    } catch (error) {
      failed++;
      logger.warn('[RegenerateConversationSummaries] Failed to re-mirror a chat summary', {
        chatId: chat.id,
        error: getErrorMessage(error),
      });
    }
  }

  logger.info('[RegenerateConversationSummaries] Backfill complete', {
    jobId: job.id,
    userId: SINGLE_USER_ID,
    summarizedChats: summarized.length,
    mirrored,
    withheldCopies,
    noLongerSummarized,
    failed,
  });
}
