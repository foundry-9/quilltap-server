/**
 * The start-up phase table's types.
 *
 * A start-up is an ordered list of phases (`SERVER_STARTUP_PHASES` in
 * `./server.ts`, the job child's two in `./child.ts`) run by
 * `runStartupPhases` (`./runner.ts`). The array order is the run order;
 * `needs` is checked by the phase-table test, never used to sort.
 *
 * This module imports types only: the table is loaded before the database key
 * is provisioned, so nothing it loads may load the logger or `env`.
 *
 * @module startup/phases/types
 */

import type { logger } from '@/lib/logger';
import type { StartupPhase as StartupPhaseName, startupState } from '@/lib/startup/startup-state';
import type { startupProgress } from '@/lib/startup/progress';

/** Which process runs a phase. */
export type StartupRole = 'server' | 'job-child';

/** What a phase needs of a logger: the root logger or a child of it. */
export type StartupLogger = Pick<typeof logger, 'debug' | 'info' | 'warn' | 'error'>;

/**
 * What happens when a phase's `run` throws.
 *
 * - `'propagate'`: rethrow; the start-up rejects (outside today's main `try`).
 * - `'fail-startup'`: log "Fatal error initializing services", record the
 *   error, set the phase `failed`, publish `subsystem:errored`, and stop.
 * - `{ level, message }`: log `message` at `level` with the error and go on.
 */
export type StartupPhaseOnError =
  | 'propagate'
  | 'fail-startup'
  | { level: 'warn' | 'error'; message: string };

/**
 * A progress label and state phase the runner sets before `run`, in that
 * order: the state phase first, then the label (whose event records the
 * state phase). Declared only where today's block opens with exactly those
 * two calls; a block that does anything before or between them keeps its
 * calls in `run`.
 */
export interface StartupPhaseProgress {
  rawLabel: string;
  prettyLabel?: string;
  statePhase?: StartupPhaseName;
}

export interface StartupPhase {
  /** kebab-case, unique within its table. */
  id: string;
  /** Required; no default. */
  roles: readonly StartupRole[];
  /** Ids that must come earlier; checked by the phase-table test, never used to sort. */
  needs?: readonly string[];
  onError: StartupPhaseOnError;
  progress?: StartupPhaseProgress;
  /** Returns `'halt'` to stop the start-up and leave the server up. */
  run(ctx: StartupContext): Promise<void | 'halt'>;
}

/**
 * What the phases of one start-up share. The logger, state and progress are
 * set by `boot-progress` on the server (the job child's runner is given its
 * logger); the settle promises are what a later phase waits for
 * (`track-background-settling` for the first three), resolved until the phase
 * that starts the work replaces them.
 */
export interface StartupContext {
  logger?: StartupLogger;
  startupState?: typeof startupState;
  startupProgress?: typeof startupProgress;
  /** The `context` field of the runner's error lines; none when unset. */
  errorLogContext?: string;
  vaultBackfillSettled: Promise<unknown>;
  mountScanSettled: Promise<unknown>;
  fileReferencesSettled: Promise<unknown>;
  /** The scan of the folders on disk, which comes after the one `mountScanSettled` stands for. */
  folderScanSettled: Promise<unknown>;
  embeddingDimensionsSettled: Promise<unknown>;
}
