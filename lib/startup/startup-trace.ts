/**
 * The start-up trace: one debug line at the start of each start-up block.
 *
 * `register()` in `instrumentation.ts` and the job child's
 * `initializeChildRuntime` call `startupTrace('<id>')` as each block begins,
 * so a recorded start shows which blocks ran, in what order. The ids are the
 * phase ids of the start-up phase table the refactor-4.17 layering spec
 * plans; the phase runner's `Startup phase started` line will take each trace
 * line's place, one for one, with the same id.
 *
 * Before `register()` has loaded the logger, nothing may load it: the
 * database key must be provisioned first. So this module imports only the
 * level table (which imports nothing), and a caller that has a logger passes
 * it. Without one the line goes to the console, under the logger's own level
 * rule (`LOG_LEVEL`, read as `lib/logger.ts` reads it), so it shows exactly
 * when the logger would have written a debug line.
 *
 * @module startup/startup-trace
 */

import { LogLevel, LOG_LEVELS } from '@/lib/logging/level';

/** The trace line's message, in the log and on the console. */
export const STARTUP_TRACE_MESSAGE = 'Startup trace';

/** What the trace needs of a logger: the root logger or a child of it. */
export interface StartupTraceLogger {
  debug(message: string, context?: Record<string, unknown>): void;
}

/**
 * Whether a debug line is written, by the rule `lib/logger.ts` applies:
 * `LOG_LEVEL`, else info, read at the call.
 */
function debugEnabled(): boolean {
  const current = LOG_LEVELS[(process.env.LOG_LEVEL as LogLevel) || LogLevel.INFO];
  return !(LOG_LEVELS[LogLevel.DEBUG] > current);
}

/**
 * Write the trace line for the start-up block `id`: through `logger` at debug
 * when one is given, else to the console when debug lines are on.
 */
export function startupTrace(id: string, logger?: StartupTraceLogger): void {
  if (logger) {
    logger.debug(STARTUP_TRACE_MESSAGE, { context: 'startup.trace', id });
    return;
  }
  if (debugEnabled()) {
    console.debug(`[startup] ${STARTUP_TRACE_MESSAGE}: ${id}`);
  }
}
