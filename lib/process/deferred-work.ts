/**
 * Work that runs after its caller has gone: a debounced follow-up to a write
 * (a store's recount and embedding pass), and a coalesced pass nobody waits
 * for. It uses the databases, so whoever closes them has to be able to wait for
 * it. This is the one place that knows of it all.
 *
 * - {@link deferWork} is the debounce: a timer that a shutdown and a lock can
 *   see. A bare `setTimeout` that reads or writes a database cannot be seen.
 * - {@link trackWork} counts a run already under way. Every pass of
 *   `createKeyedCoalescer` (`lib/utils/coalesce-by-key.ts`) is counted there.
 *
 * **At a shutdown** (a drain, `lib/process-lifecycle.ts`) what was waiting runs
 * at once and is waited for. It is not dropped: a chunk whose embedding pass
 * never ran has no vector until the next start or the next daily maintenance
 * looks for it. Work marked `canWait` is dropped.
 *
 * **At a lock** the same happens ({@link suspendDeferredWork}), and what is
 * asked for from then on, or can wait, is kept and runs at the unlock
 * ({@link resumeDeferredWork}).
 *
 * @module process/deferred-work
 */

import { logger } from '@/lib/logger';
import { registerShutdownDrain } from '@/lib/process-lifecycle';
import { processSingleton } from '@/lib/utils/process-singleton';
import { getErrorMessage } from '@/lib/error-utils';

const log = logger.child({ module: 'process:deferred-work' });

/** How long the lock waits. The work is a few database statements; one that hangs must not keep the instance unlocked. */
const SUSPEND_SETTLE_TIMEOUT_MS = 5_000;

type Run = () => Promise<unknown>;

interface DeferredWorkState {
  /** `draining`: nothing waits for a timer any more. `held`: nothing starts. */
  mode: 'open' | 'draining' | 'held';
  waiting: Map<string, { timer: ReturnType<typeof setTimeout>; run: Run; canWait: boolean }>;
  running: Set<Promise<unknown>>;
  /** What the unlock is to run. */
  owed: Map<string, Run>;
  drainRegistered: boolean;
}

const state = processSingleton<DeferredWorkState>('process.deferredWork', () => ({
  mode: 'open',
  waiting: new Map(),
  running: new Set(),
  owed: new Map(),
  drainRegistered: false,
}));

function ensureDrain(): void {
  if (state.drainRegistered) return;
  state.drainRegistered = true;
  registerShutdownDrain('deferred work', drainForShutdown);
}

function start(key: string, run: Run): void {
  void trackWork(run()).catch((error: unknown) => {
    log.error('Deferred work failed', { key, error: getErrorMessage(error) });
  });
}

/** Count a run as under way until it settles. Answers the same promise. */
export function trackWork<T>(work: Promise<T>): Promise<T> {
  ensureDrain();
  state.running.add(work);
  const done = () => { state.running.delete(work); };
  work.then(done, done);
  return work;
}

/**
 * Run `run` once, `delayMs` after the last request for `key`. The timer keeps
 * no process alive.
 *
 * @param options.canWait it need not run before a shutdown or a lock, because
 *   something else does the same work later
 */
export function deferWork(key: string, delayMs: number, run: Run, options: { canWait?: boolean } = {}): void {
  ensureDrain();
  cancelDeferredWork(key);
  const canWait = options.canWait === true;
  if (state.mode === 'held' || (state.mode === 'draining' && canWait)) {
    state.owed.set(key, run);
    return;
  }
  if (state.mode === 'draining') {
    start(key, run);
    return;
  }
  const timer = setTimeout(() => {
    state.waiting.delete(key);
    start(key, run);
  }, delayMs);
  timer.unref?.();
  state.waiting.set(key, { timer, run, canWait });
}

/** Forget what waits under `key`. A run already under way goes on. */
export function cancelDeferredWork(key: string): void {
  const waiting = state.waiting.get(key);
  if (waiting) clearTimeout(waiting.timer);
  state.waiting.delete(key);
  state.owed.delete(key);
}

/**
 * For a pass that is called directly: while the instance is locked, keep it for
 * the unlock and answer true. The caller then does not run it.
 */
export function oweWhileHeld(key: string, run: Run): boolean {
  if (state.mode !== 'held') return false;
  log.debug('Work asked for while the instance is locked; it runs at the unlock', { key });
  state.owed.set(key, run);
  return true;
}

/**
 * Whether a lock or a shutdown is finishing the work, or has. A long walk asks
 * between two steps, tracks each step, and ends when the answer is yes.
 */
export function isDeferredWorkEnding(): boolean {
  return state.mode !== 'open';
}

/** Start what waits, except what can wait longer, and wait until nothing runs. */
async function drain(): Promise<void> {
  state.mode = 'draining';
  const waiting = [...state.waiting];
  state.waiting.clear();
  log.debug('Finishing deferred work', { waiting: waiting.length, running: state.running.size });
  for (const [key, { timer, run, canWait }] of waiting) {
    clearTimeout(timer);
    if (canWait) state.owed.set(key, run);
    else start(key, run);
  }
  // Again for what the ending runs started. A lock that stopped waiting has set the mode to `held`.
  while (state.running.size > 0 && state.mode === 'draining') {
    await Promise.allSettled([...state.running]);
  }
}

/** The databases of a locked instance are closed already: nothing may start. */
async function drainForShutdown(): Promise<void> {
  if (state.mode === 'held') return;
  await drain();
}

/**
 * Finish the deferred work for a lock and let none start until
 * {@link resumeDeferredWork}. Call it after everything that asks for such work
 * has been stopped, and before the databases close.
 */
export async function suspendDeferredWork(timeoutMs: number = SUSPEND_SETTLE_TIMEOUT_MS): Promise<void> {
  if (state.mode === 'held') return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
    timer.unref?.();
  });
  await Promise.race([drain(), timedOut]);
  clearTimeout(timer);
  state.mode = 'held';
  if (state.running.size > 0) {
    log.warn('Deferred work was still running when the lock stopped waiting', { running: state.running.size, timeoutMs });
  } else {
    log.debug('Deferred work held', { owed: [...state.owed.keys()] });
  }
}

/** End a {@link suspendDeferredWork} and start what was kept. A no-op when none is in force. */
export function resumeDeferredWork(): void {
  if (state.mode !== 'held') return;
  state.mode = 'open';
  const owed = [...state.owed];
  state.owed.clear();
  log.debug('Deferred work resumed', { owed: owed.map(([key]) => key) });
  for (const [key, run] of owed) start(key, run);
}

/**
 * End the deferred work of a test instance: what waits is dropped, what runs is
 * waited for, and nothing starts until {@link _reopenDeferredWorkForTesting}.
 */
export async function _endDeferredWorkForTesting(): Promise<void> {
  state.mode = 'held';
  for (const key of [...state.waiting.keys()]) cancelDeferredWork(key);
  while (state.running.size > 0) await Promise.allSettled([...state.running]);
}

export function _reopenDeferredWorkForTesting(): void {
  state.owed.clear();
  state.mode = 'open';
  state.drainRegistered = false;
}
