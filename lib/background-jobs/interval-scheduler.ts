/**
 * The parent's periodic schedulers (LLM-log cleanup, retention maintenance,
 * the danger scan, the autonomous-room tick) are one shape: an interval, an
 * optional first run at start, start / stop / is-running. This is that shape
 * once.
 *
 * The timer state is a {@link processSingleton}: Next can evaluate a module
 * once per bundle, and a second copy of a scheduler module (the unlock route
 * re-imports instrumentation from a route bundle) must find the first copy's
 * timer running rather than start a second one. The timers are `unref`'d, a
 * run never overlaps the one before it, and each scheduler is a shutdown drain
 * (`registerShutdownDrain`): at shutdown it stops and waits for a run in
 * progress, since some runs write to the databases.
 *
 * @module background-jobs/interval-scheduler
 */

import { logger } from '@/lib/logger';
import { processSingleton } from '@/lib/utils/process-singleton';
import { registerShutdownDrain } from '@/lib/process-lifecycle';
import { getErrorMessage } from '@/lib/error-utils';

const log = logger.child({ module: 'jobs:interval-scheduler' });

export interface IntervalSchedulerOptions {
  /** Process-wide key and log label, named after the owner (`'jobs.cleanupScheduler'`). */
  key: string;
  /** One run. Its rejection is logged; the schedule carries on. */
  run: () => Promise<unknown>;
  /**
   * A first run when the scheduler starts: after `delayMs` (0, the default,
   * runs it at once), through `run` when given (a start-up variant of the
   * ordinary run), else through the ordinary run.
   */
  startup?: { delayMs?: number; run?: () => Promise<unknown> };
}

export interface IntervalScheduler {
  /** Start the interval (and the start-up run). A no-op while running. */
  start(intervalMs: number): void;
  /** Stop the interval and a start-up run that has not fired yet. */
  stop(): void;
  isRunning(): boolean;
  /** Resolves once no run is in progress. */
  settle(): Promise<void>;
}

interface SchedulerState {
  interval: ReturnType<typeof setInterval> | null;
  startup: ReturnType<typeof setTimeout> | null;
  running: boolean;
  inProgress: Promise<void> | null;
  drainRegistered: boolean;
}

/** Bind one scheduler. Call at module level; the state is shared process-wide. */
export function createIntervalScheduler(options: IntervalSchedulerOptions): IntervalScheduler {
  const { key } = options;
  const state = processSingleton<SchedulerState>(key, () => ({
    interval: null,
    startup: null,
    running: false,
    inProgress: null,
    drainRegistered: false,
  }));

  function runGuarded(run: () => Promise<unknown>, label: 'interval' | 'startup'): void {
    if (state.inProgress) {
      log.debug('Previous run still in progress; skipping this one', { scheduler: key, label });
      return;
    }
    log.debug('Scheduled run starting', { scheduler: key, label });
    const current = (async () => {
      try {
        await run();
      } catch (error) {
        log.error('Scheduled run failed', { scheduler: key, label, error: getErrorMessage(error) });
      }
    })().finally(() => {
      if (state.inProgress === current) state.inProgress = null;
    });
    state.inProgress = current;
  }

  const scheduler: IntervalScheduler = {
    start(intervalMs: number): void {
      if (state.running) {
        log.debug('Scheduler already running', { scheduler: key });
        return;
      }
      state.running = true;
      state.interval = setInterval(() => runGuarded(options.run, 'interval'), intervalMs);
      state.interval.unref?.();
      log.info('Scheduler started', { scheduler: key, intervalMs, startupDelayMs: options.startup?.delayMs ?? null });

      if (options.startup) {
        const startupRun = options.startup.run ?? options.run;
        const delayMs = options.startup.delayMs ?? 0;
        if (delayMs <= 0) {
          runGuarded(startupRun, 'startup');
        } else {
          state.startup = setTimeout(() => {
            state.startup = null;
            runGuarded(startupRun, 'startup');
          }, delayMs);
          state.startup.unref?.();
        }
      }

      if (!state.drainRegistered) {
        state.drainRegistered = true;
        registerShutdownDrain(`scheduler ${key}`, async () => {
          scheduler.stop();
          await scheduler.settle();
        });
      }
    },

    stop(): void {
      if (state.interval) clearInterval(state.interval);
      if (state.startup) clearTimeout(state.startup);
      state.interval = null;
      state.startup = null;
      const wasRunning = state.running;
      state.running = false;
      if (wasRunning) log.info('Scheduler stopped', { scheduler: key });
    },

    isRunning(): boolean {
      return state.running;
    },

    async settle(): Promise<void> {
      while (state.inProgress) {
        await state.inProgress;
      }
    },
  };
  return scheduler;
}
