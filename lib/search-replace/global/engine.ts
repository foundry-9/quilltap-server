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
 * time: two replaces over the same text would each read what the other is
 * half-way through rewriting.
 *
 * A replace cannot be undone. There is no transaction across the classes: a
 * record that fails is reported and the rest go on.
 *
 * @module search-replace/global/engine
 */

import { logger } from '@/lib/logger';
import { createOperationProgressEmitter } from '@/lib/progress/operation-progress';
import { processSingleton } from '@/lib/utils/process-singleton';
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

const log = logger.child({ module: 'search-replace:global' });

/** At most one progress frame per class this often; the last record always reports. */
const PROGRESS_INTERVAL_MS = 200;

/** A replace was asked for while another is still running. */
export class ReplaceInProgressError extends Error {
  constructor() {
    super('A search and replace is already running. Wait for it to finish, then search again.');
    this.name = 'ReplaceInProgressError';
  }
}

/** One flag for the whole process, whichever bundle asks (bug 235). */
const runState = processSingleton('quilltap.search-replace.global-run', () => ({ running: false }));

/** Whether a global replace is running in this process. */
export function isGlobalReplaceRunning(): boolean {
  return runState.running;
}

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

function runOf(request: GlobalReplaceRequest, userId: string): ReplaceRun {
  return {
    matcher: createTextMatcher(request.searchText, request.replaceText, {
      caseSensitive: request.caseSensitive,
      wholeWord: request.wholeWord,
    }),
    userId,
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
 * unreadable store does not hide what the other classes hold.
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
      previews.push(...(await step.handler.scan(run, step.wanted)));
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
          notes: [`This class could not be searched (${errorText(error)}).`],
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
 * @throws ReplaceInProgressError when a replace is already running
 */
export async function executeGlobalReplace(
  request: GlobalReplaceRequest,
  userId: string,
): Promise<GlobalReplaceResult> {
  if (runState.running) throw new ReplaceInProgressError();
  runState.running = true;

  const startedAt = Date.now();
  const progress = createOperationProgressEmitter(request.progressId);
  const run = runOf(request, userId);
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
        outcomes.push(...stepOutcomes);
        log.debug('Search and replace finished a class', { outcomes: stepOutcomes });
      } catch (error) {
        // A handler reports a bad record itself; reaching here means the class
        // could not be started at all (its records could not be listed).
        log.error('A class could not be rewritten', { targets: step.ids, error: errorText(error) });
        for (const id of step.ids) {
          outcomes.push({
            id,
            recordsChanged: 0,
            occurrences: 0,
            reembedded: 0,
            reembedQueued: 0,
            errors: [`This class could not be rewritten (${errorText(error)}).`],
            errorCount: 1,
            notes: [],
          });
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
    };
    log.info('Search and replace complete', {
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
    return result;
  } catch (error) {
    progress.fail(errorText(error));
    throw error;
  } finally {
    runState.running = false;
  }
}
