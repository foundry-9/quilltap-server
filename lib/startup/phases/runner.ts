/**
 * The start-up phase runner.
 *
 * `runStartupPhases(phases, role, ctx)` runs, in array order, each phase whose
 * `roles` include `role` (a skipped phase logs at debug). For each it logs
 * `Startup phase started`, sets the declared progress (state phase, then
 * label), awaits `run`, and logs `Startup phase finished` with the duration.
 * A `'halt'` stops the sequence and leaves the server up; a throw is handled
 * by the phase's `onError`.
 *
 * The phase lines are debug lines. Through the context's logger once there
 * is one (`boot-progress` loads it on the server), with
 * `{ context: 'startup.trace', id }`; before that to the console, as
 * `[startup] Startup phase started: <id>`, under the logger's own level rule
 * (`LOG_LEVEL`, else info, read at the call), so a line shows exactly when the
 * logger would have written it. Before `boot-progress` nothing may load the
 * logger (the database key comes first), so this module imports only the
 * level table, `lib/error-utils.ts`, the failure text and
 * `lib/process/open-operations.ts` (each phase is an open operation while it
 * runs), none of which reaches it.
 *
 * The job child's bundle includes this module (through `child-startup.ts`),
 * so it must not import the server's table: that lives in `../run-phases.ts`.
 *
 * @module startup/phases/runner
 */

import { getErrorMessage } from '@/lib/error-utils';
import { startupFailureText } from '@/lib/startup/failure-text';
import { LogLevel, LOG_LEVELS } from '@/lib/logging/level';
import { runOperation } from '@/lib/process/open-operations';
import type {
  StartupContext,
  StartupPhase,
  StartupPhaseOnError,
  StartupRole,
} from './types';

export const STARTUP_PHASE_STARTED = 'Startup phase started';
export const STARTUP_PHASE_FINISHED = 'Startup phase finished';
export const STARTUP_PHASE_SKIPPED = 'Startup phase skipped';

/** How a run of the table ended. */
export type StartupRunOutcome = 'completed' | 'halted' | 'failed';

/** A fresh context: no logger yet, every settle promise resolved. */
export function createStartupContext(
  init: Partial<StartupContext> = {},
): StartupContext {
  return {
    vaultBackfillSettled: Promise.resolve(),
    mountScanSettled: Promise.resolve(),
    fileReferencesSettled: Promise.resolve(),
    folderScanSettled: Promise.resolve(),
    embeddingDimensionsSettled: Promise.resolve(),
    ...init,
  };
}

/**
 * Whether a debug line is written, by the rule `lib/logger.ts` applies:
 * `LOG_LEVEL`, else info, read at the call.
 */
function debugEnabled(): boolean {
  const current = LOG_LEVELS[(process.env.LOG_LEVEL as LogLevel) || LogLevel.INFO];
  return !(LOG_LEVELS[LogLevel.DEBUG] > current);
}

/** One phase line: through the logger when there is one, else the console. */
function phaseLine(
  ctx: StartupContext,
  message: string,
  id: string,
  extra: { durationMs?: number; role?: StartupRole } = {},
): void {
  if (ctx.logger) {
    ctx.logger.debug(message, { context: 'startup.trace', id, ...extra });
    return;
  }
  if (debugEnabled()) {
    const suffix =
      extra.durationMs !== undefined ? ` (${extra.durationMs} ms)`
        : extra.role !== undefined ? ` (not run by ${extra.role})`
          : '';
    console.debug(`[startup] ${message}: ${id}${suffix}`);
  }
}

/** The `context` field of an error line, when the start-up has one. */
function errorFields(ctx: StartupContext): Record<string, unknown> {
  return ctx.errorLogContext ? { context: ctx.errorLogContext } : {};
}

/** A phase's own catch: log at its level and go on. */
function logPhaseError(
  ctx: StartupContext,
  onError: Exclude<StartupPhaseOnError, string>,
  error: unknown,
): void {
  const fields = { ...errorFields(ctx), error: getErrorMessage(error) };
  if (ctx.logger) {
    ctx.logger[onError.level](onError.message, fields);
    return;
  }
  console[onError.level](`[startup] ${onError.message}:`, fields.error);
}

/**
 * The start-up's bottom catch: log, record the error for the startup screen,
 * set the phase `failed`, publish `subsystem:errored`. The server stays up.
 * Before `boot-progress` there is nothing to record into, so the error
 * propagates.
 */
function failStartup(ctx: StartupContext, error: unknown, step: string): void {
  const { logger, startupState, startupProgress } = ctx;
  if (!logger || !startupState || !startupProgress) {
    throw error;
  }
  logger.error('Fatal error initializing services', {
    ...errorFields(ctx),
    phase: step,
    error: getErrorMessage(error),
    stack: error instanceof Error ? error.stack : undefined,
  });
  // What the startup screen shows under its headline.
  const message = startupFailureText(error, step);
  startupState.setError(message);
  startupState.setPhase('failed');
  startupProgress.publish({
    rawLabel: 'subsystem:errored',
    level: 'error',
    detail: message,
  });
}

/** Set a phase's declared state phase, then its label. */
function applyProgress(ctx: StartupContext, phase: StartupPhase): void {
  const progress = phase.progress;
  if (!progress) return;
  const { startupState, startupProgress } = ctx;
  if (!startupState || !startupProgress) {
    throw new Error(`Start-up phase ${phase.id} declares progress before boot-progress has run`);
  }
  if (progress.statePhase) {
    startupState.setPhase(progress.statePhase);
  }
  startupProgress.setCurrent(
    progress.rawLabel,
    progress.prettyLabel ? { prettyLabel: progress.prettyLabel } : undefined,
  );
}

/**
 * Run `phases` in order for `role`. Resolves with how the run ended; rejects
 * only when a `'propagate'` phase throws (or a `'fail-startup'` one throws
 * before `boot-progress` has loaded the state to record it in).
 */
export async function runStartupPhases(
  phases: readonly StartupPhase[],
  role: StartupRole,
  ctx: StartupContext = createStartupContext(),
): Promise<StartupRunOutcome> {
  for (const phase of phases) {
    if (!phase.roles.includes(role)) {
      phaseLine(ctx, STARTUP_PHASE_SKIPPED, phase.id, { role });
      continue;
    }

    phaseLine(ctx, STARTUP_PHASE_STARTED, phase.id);
    const startedAt = Date.now();

    // A declared label is set outside the phase's own catch, as today's
    // blocks set it before their `try`: a throw here fails the start-up.
    try {
      applyProgress(ctx, phase);
    } catch (error) {
      if (phase.onError === 'propagate') throw error;
      failStartup(ctx, error, phase.id);
      return 'failed';
    }

    let result: void | 'halt' = undefined;
    try {
      result = await runOperation(`start-up: ${phase.id}`, () => phase.run(ctx));
    } catch (error) {
      if (phase.onError === 'propagate') throw error;
      if (phase.onError === 'fail-startup') {
        failStartup(ctx, error, phase.id);
        return 'failed';
      }
      logPhaseError(ctx, phase.onError, error);
    }

    phaseLine(ctx, STARTUP_PHASE_FINISHED, phase.id, { durationMs: Date.now() - startedAt });
    if (result === 'halt') {
      return 'halted';
    }
  }
  return 'completed';
}
