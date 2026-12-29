/**
 * Carrying out a search and replace over a set of memories.
 *
 * The one loop both tools run: the per-chat / per-character wizard and the
 * Library's instance-wide tool. Every rewrite goes through `updateMemory`,
 * the hand-edit door, which embeds the new text first and writes text and
 * vector together — a memory is never left with a vector that describes its
 * old wording, and one whose new text cannot be embedded is left exactly as
 * it was (bug 233).
 *
 * After {@link EMBEDDING_FAILURE_LIMIT} memories in a row fail to embed, the
 * embedding provider is taken to be down and the rest are left for another
 * run: each attempt waits out a provider timeout, and thousands of them would
 * hold the run for hours.
 *
 * The loop is a `forEachRow`, which gives the event loop its turns (a
 * keywords-only change, or an embedder that runs in this process, awaits nothing
 * that would), and it reads each memory again before rewriting it: a long run is
 * planned from a list read at its start, and that text may have been edited since
 * (#966). The text can also change while the rewrite is being embedded, so
 * `updateMemory` is handed the plan as a function and calls it on the row it is
 * about to write (#1076).
 *
 * @module search-replace/memory-rewrite
 */

import { updateMemory } from '@/lib/memory/admission';
import { logger } from '@/lib/logger';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { getRepositories } from '@/lib/repositories/factory';
import type { Memory } from '@/lib/schemas/types';
import { planMemoryRewrite, type MemoryRewrite } from './memory-plan';
import type { TextMatcher } from './text-matcher';
import { untilStopped } from './until-stopped';
import { getErrorMessage } from '@/lib/error-utils';
import { forEachRow } from '@/lib/utils/for-each-row';

const log = logger.child({ module: 'search-replace:memory-rewrite' });

export const EMBEDDING_FAILURE_LIMIT = 5;

/** What became of one memory the term was found in. */
export type MemoryRewriteEvent =
  /** Rewritten. `reembedded` is false when only keywords changed (they are not embedded). */
  | { kind: 'changed'; memory: Memory; plan: MemoryRewrite; reembedded: boolean }
  /** Left as it was: its new text could not be embedded. */
  | { kind: 'embedding-failed'; memory: Memory; message: string }
  /** Retired, or edited so the term is no longer in it, while the replace ran: nothing left to rewrite. */
  | { kind: 'gone'; memory: Memory }
  /** Left as it was: `updateMemory` refused the edit. */
  | { kind: 'refused'; memory: Memory; reason: string }
  /** The write threw, or the memory kept changing while it was being embedded. */
  | { kind: 'error'; memory: Memory; message: string };

export interface MemoryRewriteRun {
  /** Memories the term was found in. */
  planned: number;
  /** How many of those were attempted before the run ended. */
  attempted: number;
  /** True when the run stopped because the embedding provider is not answering. */
  stoppedForEmbedding: boolean;
}

/**
 * Rewrite every memory in `memories` that holds the matcher's term, one at a
 * time. `onEvent` hears each memory's outcome, with its 1-based position
 * among the memories that will be rewritten. `stopRequested` is checked
 * before each memory; once true, the rest are left as they are (#441).
 */
export async function rewriteMemories(
  memories: readonly Memory[],
  matcher: TextMatcher,
  userId: string,
  onEvent: (event: MemoryRewriteEvent, position: number, planned: number) => void,
  stopRequested: () => boolean = () => false,
): Promise<MemoryRewriteRun> {
  const planned: Memory[] = [];
  await forEachRow(memories, (memory) => {
    if (planMemoryRewrite(memory, matcher) !== null) planned.push(memory);
  });

  let embeddingFailuresInARow = 0;
  const providerIsDown = () => embeddingFailuresInARow >= EMBEDDING_FAILURE_LIMIT;
  const attempted = await forEachRow(untilStopped(planned, () => providerIsDown() || stopRequested()), async (memory, i) => {
    let event: MemoryRewriteEvent;
    try {
      // Strict: a memory that cannot be read has not gone.
      const current = await withStrictRepositoryFailures(
        () => getRepositories().memories.findByIdForCharacter(memory.characterId, memory.id),
      );
      let plan = current ? planMemoryRewrite(current, matcher) : null;
      const outcome = plan
        ? await updateMemory(memory.characterId, memory.id, (row) => {
            plan = planMemoryRewrite(row, matcher);
            return plan?.patch ?? null;
          }, { userId })
        : null;
      if (!plan || !outcome) {
        event = { kind: 'gone', memory };
        log.debug('Memory no longer has anything to rewrite', { memoryId: memory.id, found: !!current });
      } else if (outcome.ok) {
        const reembedded = plan.patch.content !== undefined || plan.patch.summary !== undefined;
        event = { kind: 'changed', memory, plan, reembedded };
        log.debug('Replaced text in a memory', {
          memoryId: memory.id,
          characterId: memory.characterId,
          fields: Object.keys(plan.patch),
          reembedded,
        });
      } else if (outcome.reason === 'embedding-failed') {
        event = { kind: 'embedding-failed', memory, message: outcome.message };
        log.warn('Memory left unchanged: its new text could not be embedded', {
          memoryId: memory.id,
          characterId: memory.characterId,
          error: outcome.message,
        });
      } else if (outcome.reason === 'not-found') {
        event = { kind: 'gone', memory };
        log.debug('Memory gone before it could be rewritten', { memoryId: memory.id });
      } else if (outcome.reason === 'changed-meanwhile') {
        event = { kind: 'error', memory, message: outcome.message };
        log.warn('Memory left unchanged: it kept changing while it was being rewritten', { memoryId: memory.id });
      } else {
        event = { kind: 'refused', memory, reason: outcome.reason };
        log.warn('Memory left unchanged', { memoryId: memory.id, reason: outcome.reason });
      }
    } catch (error) {
      const message = getErrorMessage(error);
      event = { kind: 'error', memory, message };
      log.error('Could not replace text in a memory', { memoryId: memory.id, error: message });
    }

    embeddingFailuresInARow = event.kind === 'embedding-failed' ? embeddingFailuresInARow + 1 : 0;
    onEvent(event, i + 1, planned.length);
  });

  const remaining = planned.length - attempted;
  if (providerIsDown()) {
    log.warn('Stopped replacing in memories: the embedding provider is not answering', { attempted, remaining });
  } else if (remaining > 0) {
    log.info('Stopped replacing in memories on request', { attempted, remaining });
  }
  return { planned: planned.length, attempted, stoppedForEmbedding: providerIsDown() };
}

/** The line a result carries when a run stopped for the embedding provider. */
export function embeddingStopNote(run: MemoryRewriteRun): string {
  const remaining = run.planned - run.attempted;
  return (
    `Stopped after ${EMBEDDING_FAILURE_LIMIT} memories in a row could not be embedded: the embedding provider is not answering. ` +
    `${remaining.toLocaleString('en-US')} more ${remaining === 1 ? 'memory was' : 'memories were'} not attempted. Run the replace again once it is back.`
  );
}
