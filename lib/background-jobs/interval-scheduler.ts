/**
 * The parent's periodic schedulers (LLM-log cleanup, retention maintenance,
 * the danger scan, the autonomous-room tick) are one shape: an interval, an
 * optional first run at start, start / stop / is-running. This is that shape
 * once.
 *
 * The timer state is a {@link processSingleton}: a module can be evaluated
 * once per bundle copy in one process, and a second copy of a scheduler
 * module must find the first copy's timer running rather than start a second
 * one. The timers are `unref`'d, a
 * run never overlaps the one before it, and each scheduler is a shutdown drain
 * (`registerShutdownDrain`): at shutdown it stops and waits for a run in
 * progress, since some runs write to the databases.
 *
 * Locking the instance closes the databases while the process keeps running,
 * so every scheduler is also held for the lock: `suspendIntervalSchedulers`
 * stops them all and waits for runs in progress, and `resumeIntervalSchedulers`
 * starts again the ones it stopped (#437). A start that arrives while they are
 * held is remembered and honoured at the resume. A wipe holds them too
 * (`suspension.ts`), so a hold names its holder and the schedulers start again
 * when the last one lets go.
 *
 * @module background-jobs/interval-scheduler
 */

import { logger } from '@/lib/logger';
import { processSingleton } from '@/lib/utils/process-singleton';
import { registerShutdownDrain } from '@/lib/process-lifecycle';
import { runOperation } from '@/lib/process/open-operations';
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

/**
 * Who holds the schedulers and the job processor stopped: the lock, or one
 * wipe (`suspension.ts` makes the name, a new one each time, so that two that
 * overlap cannot release each other).
 */
export type SuspensionHolder = 'lock' | `restore:${string}` | `delete-data:${string}`;

interface SchedulerState {
  interval: ReturnType<typeof setInterval> | null;
  startup: ReturnType<typeof setTimeout> | null;
  running: boolean;
  inProgress: Promise<void> | null;
  drainRegistered: boolean;
  /** The interval of the current (or last) start, so a resume can restore it. */
  intervalMs?: number | null;
}

/** A start held back by a suspension: its interval, and whether its start-up run is still owed. */
interface HeldStart {
  intervalMs: number;
  withStartup: boolean;
}

interface RegisteredScheduler {
  scheduler: IntervalScheduler;
  begin(intervalMs: number, withStartup: boolean): void;
  pendingStartup(): boolean;
  intervalMs(): number | null;
}

/**
 * Every scheduler in the process, and the starts a hold keeps back. A
 * process singleton like each scheduler's own state, so any copy of the
 * lock route sees the schedulers start-up started.
 */
const registry = processSingleton('jobs.intervalSchedulerRegistry', () => ({
  schedulers: new Map<string, RegisteredScheduler>(),
  held: new Map<string, HeldStart>(),
}));

/** Who holds the schedulers stopped. They start again when the last one lets go. */
const suspensionHolders = processSingleton('jobs.intervalSchedulerHolders', () => new Set<SuspensionHolder>());

/** Who holds the schedulers stopped at this moment. */
export function intervalSchedulerHolders(): SuspensionHolder[] {
  return [...suspensionHolders];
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
    intervalMs: null,
  }));

  function runGuarded(run: () => Promise<unknown>, label: 'interval' | 'startup'): void {
    if (state.inProgress) {
      log.debug('Previous run still in progress; skipping this one', { scheduler: key, label });
      return;
    }
    log.debug('Scheduled run starting', { scheduler: key, label });
    const current = (async () => {
      try {
        await runOperation(`scheduled run: ${key}`, run);
      } catch (error) {
        log.error('Scheduled run failed', { scheduler: key, label, error: getErrorMessage(error) });
      }
    })().finally(() => {
      if (state.inProgress === current) state.inProgress = null;
    });
    state.inProgress = current;
  }

  function begin(intervalMs: number, withStartup: boolean): void {
    if (state.running) {
      log.debug('Scheduler already running', { scheduler: key });
      return;
    }
    state.running = true;
    state.intervalMs = intervalMs;
    state.interval = setInterval(() => runGuarded(options.run, 'interval'), intervalMs);
    state.interval.unref?.();
    log.info('Scheduler started', {
      scheduler: key,
      intervalMs,
      startupDelayMs: withStartup ? options.startup?.delayMs ?? null : null,
    });

    if (withStartup && options.startup) {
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
  }

  const scheduler: IntervalScheduler = {
    start(intervalMs: number): void {
      if (suspensionHolders.size > 0 && !state.running) {
        log.debug('Schedulers are held; this start waits for the resume', {
          scheduler: key, intervalMs, holders: [...suspensionHolders],
        });
        registry.held.set(key, { intervalMs, withStartup: true });
        return;
      }
      begin(intervalMs, true);
    },

    stop(): void {
      registry.held.delete(key);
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

  if (!registry.schedulers.has(key)) {
    registry.schedulers.set(key, {
      scheduler,
      begin,
      pendingStartup: () => state.startup !== null,
      intervalMs: () => state.intervalMs ?? null,
    });
  }
  return scheduler;
}

/**
 * How long a hold waits for scheduler runs in progress. A run that hangs (a
 * stalled model call in the room tick) must not keep the instance unlocked.
 */
export const SUSPEND_SETTLE_TIMEOUT_MS = 15_000;

/**
 * Stop every running scheduler and wait for the runs in progress: the
 * databases are about to close under them, or to be emptied. Each one stopped
 * is started again by {@link resumeIntervalSchedulers}, and so is any start
 * that arrives in between. Call it before the databases close.
 */
export async function suspendIntervalSchedulers(holder: SuspensionHolder): Promise<void> {
  suspensionHolders.add(holder);
  const stopped: string[] = [];
  for (const [key, entry] of registry.schedulers) {
    if (!entry.scheduler.isRunning()) continue;
    const intervalMs = entry.intervalMs();
    const withStartup = entry.pendingStartup();
    entry.scheduler.stop();
    if (intervalMs !== null) {
      registry.held.set(key, { intervalMs, withStartup });
      stopped.push(key);
    }
  }
  log.info('Interval schedulers held', { holder, stopped });
  const settled = Promise.all([...registry.schedulers.values()].map(entry => entry.scheduler.settle()));
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timedOut = new Promise<'timeout'>(resolve => {
    timer = setTimeout(() => resolve('timeout'), SUSPEND_SETTLE_TIMEOUT_MS);
    (timer as { unref?: () => void }).unref?.();
  });
  const outcome = await Promise.race([settled.then(() => 'settled' as const), timedOut]);
  if (timer) clearTimeout(timer);
  if (outcome === 'timeout') {
    log.warn('An interval scheduler run was still going when the hold stopped waiting for it', {
      holder,
      timeoutMs: SUSPEND_SETTLE_TIMEOUT_MS,
    });
  } else {
    log.debug('Interval scheduler runs in progress have settled', { holder });
  }
}

/**
 * End one holder's {@link suspendIntervalSchedulers}. When it was the last,
 * start again each scheduler that was stopped, and each start that waited. A
 * scheduler that had already run its start-up run does not run it again. A
 * no-op for a holder that holds nothing.
 */
export function resumeIntervalSchedulers(holder: SuspensionHolder): void {
  if (!suspensionHolders.delete(holder)) return;
  if (suspensionHolders.size > 0) {
    log.debug('Interval schedulers stay stopped: something else holds them', { holder, holders: [...suspensionHolders] });
    return;
  }
  const held = [...registry.held.entries()];
  registry.held.clear();
  for (const [key, start] of held) {
    const entry = registry.schedulers.get(key);
    if (!entry) continue;
    entry.begin(start.intervalMs, start.withStartup);
  }
  log.info('Interval schedulers resumed', { holder, resumed: held.map(([key]) => key) });
}
