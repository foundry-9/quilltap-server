/**
 * Which search and replace is running: the one answer for both tools (#441).
 *
 * The Library's instance-wide replace and the per-chat / per-character wizard
 * rewrite the same chats and memories, so they never run together: a global
 * replace waits for no wizard run to be in progress, and a wizard run is
 * refused while a global replace is going. Several wizard runs may overlap;
 * each is bounded to one chat or one character.
 *
 * A global replace runs inside the request that asked for it and goes on if
 * that request's tab is closed. The page asks {@link getGlobalReplaceStatus}
 * what is running, re-attaches to its progress by `progressId`, and reads the
 * finished run's result here when it ends; {@link requestGlobalReplaceStop}
 * asks the run to stop before its next record.
 *
 * State is a {@link processSingleton}: every bundle sees the same run (bug 235).
 *
 * @module search-replace/run-lock
 */

import { logger } from '@/lib/logger';
import { processSingleton } from '@/lib/utils/process-singleton';
import type { ReplaceTargetId } from './targets';
import type { GlobalReplaceResult } from './types';

const log = logger.child({ module: 'search-replace:run-lock' });

/** A replace was asked for while one that conflicts with it is still running. */
export class ReplaceInProgressError extends Error {
  constructor(message = 'A search and replace is already running. Wait for it to finish, then search again.') {
    super(message);
    this.name = 'ReplaceInProgressError';
  }
}

/** What the page needs to show a running global replace it did not start. */
export interface GlobalRunInfo {
  progressId: string | null;
  startedAt: string;
  searchText: string;
  replaceText: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  targets: ReplaceTargetId[];
}

export interface ActiveGlobalRun extends GlobalRunInfo {
  /** Set by {@link requestGlobalReplaceStop}; the run stops before its next record. */
  stopRequested: boolean;
}

/** The last global replace to end, kept so a page that re-attached can read how it ended. */
export interface FinishedGlobalRun {
  progressId: string | null;
  finishedAt: string;
  /** `stopped`: ended early because a stop was asked for; its result says what was done. */
  outcome: 'completed' | 'stopped' | 'failed';
  result: GlobalReplaceResult | null;
  error: string | null;
}

export interface GlobalReplaceStatus {
  running: ActiveGlobalRun | null;
  last: FinishedGlobalRun | null;
  /** Per-chat / per-character runs in progress. */
  scopedRuns: number;
}

interface LockState {
  global: ActiveGlobalRun | null;
  last: FinishedGlobalRun | null;
  scoped: number;
}

const state = processSingleton<LockState>('quilltap.search-replace.run-lock', () => ({
  global: null,
  last: null,
  scoped: 0,
}));

/**
 * Claim the lock for a global replace.
 *
 * @throws ReplaceInProgressError when a global replace or a wizard run is going
 */
export function beginGlobalReplace(info: GlobalRunInfo): ActiveGlobalRun {
  if (state.global) throw new ReplaceInProgressError();
  if (state.scoped > 0) {
    throw new ReplaceInProgressError(
      'A search and replace in one chat or character is still running. Wait for it to finish, then search again.',
    );
  }
  const run: ActiveGlobalRun = { ...info, stopRequested: false };
  state.global = run;
  log.debug('Global replace claimed the run lock', { progressId: info.progressId, targets: info.targets });
  return run;
}

/** Release the lock, recording how the run ended. */
export function endGlobalReplace(run: ActiveGlobalRun, finished: Omit<FinishedGlobalRun, 'progressId' | 'finishedAt'>): void {
  if (state.global !== run) return;
  state.global = null;
  state.last = { progressId: run.progressId, finishedAt: new Date().toISOString(), ...finished };
  log.debug('Global replace released the run lock', { progressId: run.progressId, outcome: finished.outcome });
}

/** Ask the running global replace to stop. False when none is running. */
export function requestGlobalReplaceStop(): boolean {
  const run = state.global;
  if (!run) return false;
  if (!run.stopRequested) {
    run.stopRequested = true;
    log.info('Stop requested for the running search and replace', { progressId: run.progressId });
  }
  return true;
}

/** What is running, and how the last global replace ended. */
export function getGlobalReplaceStatus(): GlobalReplaceStatus {
  return {
    running: state.global ? { ...state.global, targets: [...state.global.targets] } : null,
    last: state.last,
    scopedRuns: state.scoped,
  };
}

/** Whether a global replace is running in this process. */
export function isGlobalReplaceRunning(): boolean {
  return state.global !== null;
}

/**
 * Run one per-chat / per-character replace under the lock.
 *
 * @throws ReplaceInProgressError while a global replace is running
 */
export async function withScopedReplace<T>(work: () => Promise<T>): Promise<T> {
  if (state.global) {
    throw new ReplaceInProgressError(
      'The Library\'s Search & Replace is running. Wait for it to finish, then try again.',
    );
  }
  state.scoped++;
  try {
    return await work();
  } finally {
    state.scoped--;
  }
}

/** Forget all state (tests only). */
export function resetReplaceRunLockForTests(): void {
  state.global = null;
  state.last = null;
  state.scoped = 0;
}
