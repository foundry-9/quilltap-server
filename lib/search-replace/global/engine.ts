/**
 * The Library's Search & Replace: one term, rewritten across every class of
 * record the operator leaves switched on.
 *
 * Two entry points over the same handlers and the same matcher, so a preview
 * and the replace behind it cannot disagree about what counts:
 *
 *  - {@link previewGlobalReplace} scans and writes nothing.
 *  - {@link executeGlobalReplace} rewrites, one class after another, each
 *    through its own write door. Those doors are what keep embeddings in
 *    step: a memory is embedded again before it is written, a document's
 *    write re-chunks it and queues its embedding, and a chat whose messages
 *    changed has a fresh render of its archive queued. Nothing here embeds or
 *    enqueues an embedding by hand.
 *
 * Parent-process only: the doors report what they changed, and several
 * publish realtime hints. Runs in the request that asked for it, with
 * progress on the operation-progress bus (`lib/progress/`), and one run at a
 * time, never beside the per-chat / per-character wizard: two replaces over
 * the same text would each read what the other is half-way through
 * rewriting. Which run holds the lock, how to stop it and how the last one
 * ended are `lib/search-replace/run-lock.ts` (#441).
 *
 * A replace cannot be undone. There is no transaction across the classes: a
 * record that fails is reported and the rest go on.
 *
 * @module search-replace/global/engine
 */

import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { logger } from '@/lib/logger';
import { publicErrorMessage } from '@/lib/public-error-text';
import { createOperationProgressEmitter } from '@/lib/progress/operation-progress';
import { createTextMatcher } from '../text-matcher';
import { findReplaceTarget, REPLACE_TARGET_IDS, type ReplaceTargetId } from '../targets';
import type {
  GlobalReplacePreview,
  GlobalReplaceProgressEvent,
  GlobalReplaceRequest,
  GlobalReplaceResult,
  TargetOutcome,
  TargetPreview,
} from '../types';
import { errorText, type ProgressReporter, type ReplaceRun, type ReplaceTargetHandler } from './handler';
import { REPLACE_HANDLERS } from './registry';
import { beginGlobalReplace, endGlobalReplace, requestGlobalReplaceStop } from '../run-lock';
import { openStoppable } from '@/lib/process/stoppable-runs';

const log = logger.child({ module: 'search-replace:global' });

/** At most one progress frame per class this often; the last record always reports. */
const PROGRESS_INTERVAL_MS = 200;

// Re-exported: the route and older callers import the error from here.
export { ReplaceInProgressError, isGlobalReplaceRunning } from '../run-lock';

/** The note a class carries when a stop ended the run before it was reached. */
export const NOT_STARTED_NOTE = 'Not started: the replace was stopped before it reached this class.';
/** The note a class carries when a stop ended it part-way. */
export const STOPPED_PART_WAY_NOTE = 'Stopped part-way on request; the records after the stop were left as they were.';

interface Step {
  handler: ReplaceTargetHandler;
  wanted: ReadonlySet<ReplaceTargetId>;
  /** The wanted ids this handler serves, in its own order. */
  ids: ReplaceTargetId[];
}

function stepsFor(targets: readonly ReplaceTargetId[]): Step[] {
  const wanted = new Set<ReplaceTargetId>(targets);
  const steps: Step[] = [];
  for (const handler of REPLACE_HANDLERS) {
    const ids = handler.ids.filter((id) => wanted.has(id));
    if (ids.length > 0) steps.push({ handler, wanted, ids });
  }
  return steps;
}

function runOf(
  request: GlobalReplaceRequest,
  userId: string,
  stopRequested: () => boolean = () => false,
): ReplaceRun {
  return {
    matcher: createTextMatcher(request.searchText, request.replaceText, {
      caseSensitive: request.caseSensitive,
      wholeWord: request.wholeWord,
    }),
    userId,
    stopRequested,
  };
}

function emptyOutcome(id: ReplaceTargetId, notes: string[] = [], errors: string[] = []): TargetOutcome {
  return {
    id,
    recordsChanged: 0,
    occurrences: 0,
    reembedded: 0,
    reembedQueued: 0,
    errors,
    errorCount: errors.length,
    notes,
  };
}

/** Answers in the catalogue's order, whatever order the handlers ran in. */
function inCatalogueOrder<T extends { id: ReplaceTargetId }>(entries: T[]): T[] {
  const order = new Map(REPLACE_TARGET_IDS.map((id, index) => [id, index]));
  return [...entries].sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
}

function labelOf(ids: readonly ReplaceTargetId[]): string {
  return ids.map((id) => findReplaceTarget(id)?.label ?? id).join(' & ');
}

/**
 * Count what a replace would change, class by class. Writes nothing. A class
 * that cannot be searched answers with zero and a note saying why, so one
 * unreadable store does not hide what the other classes hold. The scans only
 * read, and read strictly: a read that failed is not a count of zero.
 */
export async function previewGlobalReplace(
  request: GlobalReplaceRequest,
  userId: string,
): Promise<GlobalReplacePreview> {
  const startedAt = Date.now();
  const run = runOf(request, userId);
  const previews: TargetPreview[] = [];

  for (const step of stepsFor(request.targets)) {
    try {
      previews.push(...(await withStrictRepositoryFailures(() => step.handler.scan(run, step.wanted))));
    } catch (error) {
      log.error('A class could not be searched for the replace preview', {
        targets: step.ids,
        error: errorText(error),
      });
      for (const id of step.ids) {
        previews.push({
          id,
          records: 0,
          occurrences: 0,
          samples: [],
          notes: [`This class could not be searched (${publicErrorMessage(error)}).`],
        });
      }
    }
  }

  const targets = inCatalogueOrder(previews);
  const preview: GlobalReplacePreview = {
    targets,
    totalRecords: targets.reduce((sum, target) => sum + target.records, 0),
    totalOccurrences: targets.reduce((sum, target) => sum + target.occurrences, 0),
  };
  log.info('Search and replace preview', {
    searchTextLength: request.searchText.length,
    caseSensitive: request.caseSensitive,
    wholeWord: request.wholeWord,
    classes: request.targets.length,
    totalRecords: preview.totalRecords,
    totalOccurrences: preview.totalOccurrences,
    durationMs: Date.now() - startedAt,
  });
  return preview;
}

/**
 * Rewrite the term in every wanted class.
 *
 * @throws ReplaceInProgressError when a replace is already running, here or
 *   in the per-chat / per-character wizard
 */
export async function executeGlobalReplace(
  request: GlobalReplaceRequest,
  userId: string,
): Promise<GlobalReplaceResult> {
  const lock = beginGlobalReplace({
    progressId: request.progressId ?? null,
    startedAt: new Date().toISOString(),
    searchText: request.searchText,
    replaceText: request.replaceText,
    caseSensitive: request.caseSensitive,
    wholeWord: request.wholeWord,
    targets: [...request.targets],
  });

  // A lock ends it as the user's own stop does: before its next record.
  let stoppable: { end: () => void };
  try {
    stoppable = openStoppable('search-replace', { onStop: () => { requestGlobalReplaceStop(); } });
  } catch (error) {
    endGlobalReplace(lock, { outcome: 'failed', result: null, error: publicErrorMessage(error) });
    throw error;
  }

  const startedAt = Date.now();
  const progress = createOperationProgressEmitter(request.progressId);
  const run = runOf(request, userId, () => lock.stopRequested);
  const steps = stepsFor(request.targets);
  const outcomes: TargetOutcome[] = [];

  log.info('Search and replace starting', {
    searchTextLength: request.searchText.length,
    replaceTextLength: request.replaceText.length,
    caseSensitive: request.caseSensitive,
    wholeWord: request.wholeWord,
    targets: request.targets,
  });

  try {
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      if (lock.stopRequested) {
        for (const id of step.ids) outcomes.push(emptyOutcome(id, [NOT_STARTED_NOTE]));
        continue;
      }
      progress.publish<GlobalReplaceProgressEvent>({
        kind: 'target',
        targetId: step.ids[0],
        label: labelOf(step.ids),
        index: i + 1,
        total: steps.length,
        ts: Date.now(),
      });

      let lastReportAt = 0;
      const report: ProgressReporter = (targetId, done, total) => {
        const now = Date.now();
        if (done < total && now - lastReportAt < PROGRESS_INTERVAL_MS) return;
        lastReportAt = now;
        progress.publish<GlobalReplaceProgressEvent>({ kind: 'progress', targetId, done, total, ts: now });
      };

      try {
        const stepOutcomes = await step.handler.apply(run, step.wanted, report);
        // A stop that landed during this class ended it part-way.
        const stoppedHere = lock.stopRequested;
        outcomes.push(...(stoppedHere
          ? stepOutcomes.map((outcome) => ({ ...outcome, notes: [...outcome.notes, STOPPED_PART_WAY_NOTE] }))
          : stepOutcomes));
        log.debug('Search and replace finished a class', { outcomes: stepOutcomes });
      } catch (error) {
        // A handler reports a bad record itself; reaching here means the class
        // could not be started at all (its records could not be listed).
        log.error('A class could not be rewritten', { targets: step.ids, error: errorText(error) });
        for (const id of step.ids) {
          outcomes.push(emptyOutcome(id, [], [`This class could not be rewritten (${publicErrorMessage(error)}).`]));
        }
      }
    }

    const targets = inCatalogueOrder(outcomes);
    const result: GlobalReplaceResult = {
      targets,
      totalRecordsChanged: targets.reduce((sum, target) => sum + target.recordsChanged, 0),
      totalOccurrences: targets.reduce((sum, target) => sum + target.occurrences, 0),
      totalErrors: targets.reduce((sum, target) => sum + target.errorCount, 0),
      durationMs: Date.now() - startedAt,
      stopped: lock.stopRequested,
    };
    log.info(result.stopped ? 'Search and replace stopped on request' : 'Search and replace complete', {
      totalRecordsChanged: result.totalRecordsChanged,
      totalOccurrences: result.totalOccurrences,
      totalErrors: result.totalErrors,
      durationMs: result.durationMs,
      byClass: targets.map((target) => ({
        id: target.id,
        recordsChanged: target.recordsChanged,
        reembedded: target.reembedded,
        reembedQueued: target.reembedQueued,
        errors: target.errorCount,
      })),
    });
    progress.finish();
    endGlobalReplace(lock, { outcome: result.stopped ? 'stopped' : 'completed', result, error: null });
    return result;
  } catch (error) {
    progress.fail(errorText(error));
    endGlobalReplace(lock, { outcome: 'failed', result: null, error: publicErrorMessage(error) });
    throw error;
  } finally {
    stoppable.end();
  }
}
