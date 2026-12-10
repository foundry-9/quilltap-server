/**
 * Processor host (parent-side)
 *
 * Owns the lifecycle of the forked job-runner child process. Public surface
 * matches the legacy `lib/background-jobs/processor.ts` exports so existing
 * callers (queue-service, embedding-reindex handler, sillytavern import)
 * keep working without modification.
 *
 * Responsibilities:
 *   - spawn / respawn the child
 *   - route IPC messages between the dispatcher (claim loop, write applier)
 *     and the child
 *   - re-emit child log records through the parent's main-thread logger
 *   - drain the child when the process stops: it is one of the shutdown
 *     drains the process lifecycle (`lib/process-lifecycle.ts`) waits for
 *     before the databases close
 *   - drain it the same way for a deliberate stop (the Tasks Queue's Stop
 *     Queue), which is neither a crash nor a reason to respawn
 *
 * This module is HMR-safe: the live `ChildProcess` and the dispatcher state
 * are stashed on `globalThis`, mirroring the dev-only repository singleton
 * trick used elsewhere in the codebase. Without that, every file save in
 * `next dev` would spawn a new child while leaving the previous one
 * orphaned.
 */

import type { ChildProcess } from 'child_process';
import fs from 'fs';
import path from 'path';
import * as nodeModule from 'node:module';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import {
  ChildToParentMessage,
  ParentToChildMessage,
  isChildToParentMessage,
} from '../ipc-types';
import {
  startDispatcher,
  stopDispatcher,
  dispatcherWake,
  getDispatcherSnapshot,
  handleChildJobResult,
  abandonInFlightJobs,
  getInFlightJobIds,
  settlePostCommitWork,
} from './job-dispatcher';
import { dispatchHostRpc } from './host-rpc-dispatcher';
import { applyChildActivityDelta, resetChildActivity } from '../activity-registry';
import { applyChildAgentRun, resetChildAgentRuns } from '@/lib/agent-runs/registry';
import { registerShutdownDrain } from '@/lib/process-lifecycle';
import { startupState } from '@/lib/startup/startup-state';

const log = logger.child({ module: 'jobs:processor-host' });

// Load `child_process.fork` via createRequire so Turbopack's static analyzer
// can't see the call site. With a direct `import { fork }`, Turbopack treats
// `fork(entry, ...)` as a module-resolving call and tries to bundle the
// `entry` string as an import (failing with `Can't resolve './ROOT/...'`).
// Routing through createRequire keeps the lookup runtime-only.
const dynamicRequire = nodeModule.createRequire(/*turbopackIgnore: true*/ process.cwd() + '/');
const { fork } = dynamicRequire('child_process') as typeof import('child_process');

// ============================================================================
// HMR-safe global state
// ============================================================================

interface HostState {
  child: ChildProcess | null;
  spawning: boolean;
  shuttingDown: boolean;
  childCrashed: boolean;
  restartTimestamps: number[];
  shutdownDrainRegistered: boolean;
  /**
   * Parent-side work a child message started and the databases must outlive:
   * applying a finished job's writes, answering a host-RPC. The shutdown
   * drain waits for it before the teardown closes the connections.
   */
  pendingParentWork: Set<Promise<unknown>>;
  /**
   * The processor was stopped on purpose (`stopProcessor`) and has not been
   * started again: nothing respawns the child, and its exit is not a crash.
   */
  stopped?: boolean;
  /** The child a deliberate stop is draining; its exit is expected. */
  stoppedChild?: ChildProcess | null;
  /** The deliberate stop in progress, if any. */
  stopping?: Promise<void> | null;
  /**
   * The processor is held stopped for a lock (`suspendProcessor`): unlike a
   * plain stop, no start reaches it until `resumeProcessor`.
   */
  suspended?: boolean;
}

declare global {
  var __quilltapJobHost: HostState | undefined;
}

function getState(): HostState {
  if (!globalThis.__quilltapJobHost) {
    globalThis.__quilltapJobHost = {
      child: null,
      spawning: false,
      shuttingDown: false,
      childCrashed: false,
      restartTimestamps: [],
      shutdownDrainRegistered: false,
      pendingParentWork: new Set(),
      stopped: false,
      stoppedChild: null,
      stopping: null,
    };
  }
  // A state object made by an earlier build of this module (dev hot reload)
  // lacks the newer field.
  globalThis.__quilltapJobHost.pendingParentWork ??= new Set();
  return globalThis.__quilltapJobHost;
}

/** Keep `work` in `pendingParentWork` until it settles. */
function trackParentWork(work: Promise<unknown>): void {
  const pending = getState().pendingParentWork;
  pending.add(work);
  work.finally(() => pending.delete(work)).catch(() => {
    // The work's own handler logs its failure; this chain only untracks it.
  });
}

// ============================================================================
// Restart policy
// ============================================================================

const RESTART_BACKOFF_MS = 5_000;
const RESTART_WINDOW_MS = 60_000;
const RESTART_CAP = 5;

function recordRestart(): void {
  const state = getState();
  const now = Date.now();
  state.restartTimestamps = state.restartTimestamps.filter(t => now - t < RESTART_WINDOW_MS);
  state.restartTimestamps.push(now);
}

function shouldGiveUp(): boolean {
  const state = getState();
  return state.restartTimestamps.length >= RESTART_CAP;
}

/**
 * The child refuses to run without the encryption pepper (it cannot open the
 * database), and it inherits the pepper from this process's environment at
 * fork time. Before first-run setup, or while a passphrase-locked instance
 * waits to be unlocked, there is no pepper — so a fork would only exit 1 and
 * spend the restart budget, and once that budget is gone nothing respawns the
 * child after setup succeeds. Jobs enqueued in that window simply stay
 * pending until the pepper arrives and someone wakes the processor.
 */
function pepperAvailable(): boolean {
  return !!process.env.ENCRYPTION_MASTER_PEPPER;
}

// ============================================================================
// Spawning the child
// ============================================================================

function getChildEntryPath(): string {
  // Next.js webpack-bundles server modules, so `__dirname` here resolves
  // to a synthetic path like `/ROOT/...` instead of the real source
  // location. Resolve against `process.cwd()` instead — both `npm run dev`
  // (tsx server.ts) and `next start` run from the project root, so
  // `lib/background-jobs/child/child-entry.{js,ts}` is always there.
  //
  // Prefer the precompiled `.js` when present: the standalone tarball
  // build (`scripts/build-standalone-tarball.mjs`) bundles the child entry
  // with esbuild so the forked process — which has no tsx loader and no
  // tsconfig-paths resolver — can `require` it directly. The `.ts`
  // fallback covers `npm run dev`, where tsx is on `process.execArgv`.
  const baseDir = path.resolve(/*turbopackIgnore: true*/ process.cwd(), 'lib', 'background-jobs', 'child');
  const compiled = path.join(baseDir, 'child-entry.js');
  const source = path.join(baseDir, 'child-entry.ts');
  const candidate = fs.existsSync(/*turbopackIgnore: true*/ compiled) ? compiled : source;
  if (!fs.existsSync(/*turbopackIgnore: true*/ candidate)) {
    throw new Error(
      `Background-job child entry not found at ${baseDir} (looked for child-entry.js and child-entry.ts). ` +
      `Ensure the working directory is the Quilltap project root (process.cwd() = "${process.cwd()}").`
    );
  }
  return candidate;
}

function spawnChild(): ChildProcess {
  const state = getState();
  if (state.child && !state.child.killed) {
    return state.child;
  }
  state.spawning = true;

  const entry = getChildEntryPath();
  log.info('Spawning background-job child', { entry, pid: process.pid });

  const child = fork(entry, [], {
    env: {
      ...process.env,
      QUILLTAP_JOB_CHILD: '1',
    },
    // Inherit tsx's loader flags so the child can execute the .ts entry file.
    execArgv: process.execArgv,
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    // Advanced serialization (V8 structured-clone) preserves typed arrays
    // (Float32Array embeddings), Buffers, and Maps over IPC. The default
    // 'json' serialization would mangle Float32Array into a plain object
    // which then fails Zod validation in the parent's write applier.
    serialization: 'advanced',
  });

  state.child = child;
  state.spawning = false;

  child.on('message', handleChildMessage);

  child.on('error', err => {
    log.error('Child process error', { error: getErrorMessage(err) });
  });

  child.on('exit', (code, signal) => {
    log.warn('Child process exited', { code, signal });
    // Any activity spans the child had open die with it. Zero the mirror or a
    // crash mid-generation pins a chip above zero until the server restarts.
    resetChildActivity();
    // Likewise the tool loops it was reporting: their logs end with it.
    resetChildAgentRuns();
    if (state.child === child) state.child = null;
    if (state.shuttingDown) return;
    if (state.stoppedChild === child) {
      // A deliberate stop: `stopProcessor` drains and abandons; no respawn.
      state.stoppedChild = null;
      log.debug('Background-job child stopped on request; not respawning');
      return;
    }

    // Not an orderly exit: the jobs it was running die with it. Stop claiming
    // (a claim now could only fail against no child; the respawn restarts the
    // dispatcher) and hand those jobs back once the IPC channel has closed, so
    // a result the child sent just before it died is applied, not abandoned.
    stopDispatcher();
    const lostJobIds = getInFlightJobIds();
    child.once('close', () => {
      trackParentWork(
        abandonInFlightJobs(
          `Background-job child exited (code ${code ?? 'none'}, signal ${signal ?? 'none'}) before the job finished`,
          lostJobIds,
        ),
      );
    });

    if (code !== 0) {
      recordRestart();
      if (shouldGiveUp()) {
        state.childCrashed = true;
        log.error('Child crashed too often; giving up. Restart the server to retry.', {
          crashCount: state.restartTimestamps.length,
        });
        return;
      }
      setTimeout(() => {
        if (!state.shuttingDown && !state.stopped && !state.child) {
          if (!pepperAvailable()) {
            log.debug('Not respawning background-job child: encryption key not resolved yet');
            return;
          }
          log.info('Respawning background-job child after crash backoff', {
            backoffMs: RESTART_BACKOFF_MS,
          });
          spawnChild();
          startDispatcher();
        }
      }, RESTART_BACKOFF_MS);
    }
  });

  registerChildShutdownDrain();
  return child;
}

function handleChildMessage(raw: unknown): void {
  if (!isChildToParentMessage(raw)) {
    log.warn('Child sent malformed IPC message', { raw });
    return;
  }
  const msg = raw as ChildToParentMessage;
  switch (msg.type) {
    case 'job-result':
      trackParentWork(
        handleChildJobResult(msg).catch(err => {
          log.error('Failed to apply child job result', {
            jobId: msg.jobId,
            error: getErrorMessage(err),
          });
        }),
      );
      break;
    case 'log':
      replayLogRecord(msg.record);
      break;
    case 'shutdown-ack':
      log.info('Child acknowledged shutdown');
      break;
    case 'activity':
      // Inline work inside a job handler (Concierge classification, an
      // embedding, an image the handler generates itself) mirrored up so the
      // toolbar chips cover it too.
      applyChildActivityDelta(msg);
      break;
    case 'agent-run':
      // A tool loop inside a job handler (an autonomous room's Carina
      // answerer, a researched consult) mirrored up so its log can be read.
      applyChildAgentRun(msg);
      break;
    case 'host-rpc':
      trackParentWork(
        dispatchHostRpc(msg)
          .then(response => sendToChild(response))
          .catch(err => {
            log.error('host-rpc dispatch threw before reply', {
              method: msg.method,
              requestId: msg.requestId,
              error: getErrorMessage(err),
            });
          }),
      );
      break;
  }
}

function replayLogRecord(record: { level: string; message: string; timestamp: string; context?: string; meta?: Record<string, unknown> }): void {
  // Re-emit the child's log line through the parent's logger so it lands in
  // the same combined.log / error.log without competing for the file handle.
  const meta = { ...(record.meta ?? {}), childLog: true, childContext: record.context };
  switch (record.level) {
    case 'error': log.error(record.message, meta); break;
    case 'warn':  log.warn(record.message, meta); break;
    case 'info':  log.info(record.message, meta); break;
    case 'trace': log.trace(record.message, meta); break;
    // 'debug' and anything unrecognised: re-emit at debug, never at info. The
    // child has already filtered against the shared LOG_LEVEL (it inherits the
    // parent's env), so promoting an unknown level here would only mislabel it
    // and let it slip past a level filter downstream.
    default:      log.debug(record.message, meta); break;
  }
}

// ============================================================================
// Shutdown drain (parent shutdown)
// ============================================================================

/**
 * How long the child may take to finish its in-flight jobs before it is
 * killed. Under the process lifecycle's whole drain window
 * (`SHUTDOWN_DRAIN_TIMEOUT_MS`, five seconds), so a job that finishes just in
 * time still has its writes applied before the databases close.
 */
export const CHILD_DRAIN_TIMEOUT_MS = 4_000;

/** Resolve true when `promise` settles within `ms`, false when time runs out first. */
function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  return new Promise<boolean>(resolve => {
    const timer = setTimeout(() => resolve(false), ms);
    promise.then(
      () => { clearTimeout(timer); resolve(true); },
      () => { clearTimeout(timer); resolve(true); },
    );
  });
}

/** How long a stop waits for a child it had to kill to close. */
const CHILD_KILL_GRACE_MS = 1_000;

/**
 * How long the shutdown drain waits for a child it had to kill to close.
 * Shorter than {@link CHILD_KILL_GRACE_MS}: it must fit, with the abandon of
 * the child's jobs, in what is left of the lifecycle's drain window after
 * {@link CHILD_DRAIN_TIMEOUT_MS}.
 */
const CHILD_SHUTDOWN_KILL_GRACE_MS = 400;

/**
 * Ask `child` to finish its in-flight jobs and wait for `closed` — 'close',
 * not 'exit': it fires once the process has exited AND its IPC channel has
 * closed, so every `job-result` the child sent has been read and its apply is
 * in `pendingParentWork` by then. Kills it with SIGTERM after
 * {@link CHILD_DRAIN_TIMEOUT_MS}. Resolves true when it finished in time.
 */
async function drainChild(child: ChildProcess, closed: Promise<void>, purpose: 'shutdown' | 'stop'): Promise<boolean> {
  log.info('Asking the background-job child to finish its jobs', {
    purpose,
    inFlight: getDispatcherSnapshot().inFlight,
    timeoutMs: CHILD_DRAIN_TIMEOUT_MS,
  });
  sendToChild({ type: 'shutdown' });
  if (await settlesWithin(closed, CHILD_DRAIN_TIMEOUT_MS)) return true;
  log.warn('Background-job child did not finish in time; killing it', {
    purpose,
    timeoutMs: CHILD_DRAIN_TIMEOUT_MS,
  });
  child.kill('SIGTERM');
  return false;
}

/** A promise for `child`'s 'close' event. Make it before asking the child to go. */
function childClosed(child: ChildProcess): Promise<void> {
  return new Promise<void>(resolve => child.once('close', () => resolve()));
}

/**
 * Wait for the parent-side work child messages started (applying results,
 * answering host-RPCs) and the post-commit hooks that work started.
 */
async function settleParentWork(): Promise<void> {
  const pending = getState().pendingParentWork;
  while (pending.size > 0) {
    log.debug('Waiting for the parent to finish applying job results', { pending: pending.size });
    await Promise.allSettled([...pending]);
  }
  await settlePostCommitWork();
}

/**
 * Stop the job child for process shutdown: stop claiming, ask the child to
 * finish its in-flight jobs, wait for it to exit (killing it after
 * {@link CHILD_DRAIN_TIMEOUT_MS}), then wait for the parent to finish
 * applying what the child sent back and for the post-commit hooks those
 * applies started. Resolves only once nothing here will touch a database
 * again, which is what lets the teardown close them.
 */
export async function drainJobChildForShutdown(): Promise<void> {
  const state = getState();
  state.shuttingDown = true;
  stopDispatcher();

  const child = state.child;
  if (child && !child.killed) {
    const closed = childClosed(child);
    const finished = await drainChild(child, closed, 'shutdown');
    // A child killed for outliving the drain has a short moment to close, so
    // a result it sent just before the kill is read and applied rather than
    // abandoned. The wait is short: the whole drain window is
    // SHUTDOWN_DRAIN_TIMEOUT_MS and the abandon below still needs the
    // databases open.
    if (!finished && !(await settlesWithin(closed, CHILD_SHUTDOWN_KILL_GRACE_MS))) {
      log.warn('Background-job child had not closed after SIGTERM; abandoning its jobs anyway', { pid: child.pid });
    }
  } else {
    log.debug('No background-job child to drain');
  }

  // Hand back whatever the child did not finish, as a stop and a crash do.
  // Left PROCESSING, the next start's orphan reset would mark it DEAD and it
  // would never be retried (#436).
  await abandonInFlightJobs('Quilltap shut down before the job finished');
  await settleParentWork();
  log.debug('Background-job child drained for shutdown');
}

function registerChildShutdownDrain(): void {
  const state = getState();
  if (state.shutdownDrainRegistered) return;
  state.shutdownDrainRegistered = true;
  registerShutdownDrain('background-job child', drainJobChildForShutdown);
}

// ============================================================================
// Public API (mirrors legacy processor.ts exports)
// ============================================================================

export function ensureProcessorRunning(): void {
  // The processor host only has work to do in the parent. Code paths
  // inside the child (e.g. `initializePlugins` reaching into a service
  // that calls `ensureProcessorRunning`) must be no-ops — otherwise the
  // child tries to fork a grandchild, start its own dispatcher, and
  // claim jobs against its readonly DB.
  if (process.env.QUILLTAP_JOB_CHILD === '1') return;

  const state = getState();
  if (state.shuttingDown) return;
  // If the exit handler already gave up after RESTART_CAP failures, don't let
  // a fresh enqueue silently respawn. Without this, every enqueueJob() call
  // re-enters the crash loop because the give-up path only suppresses the
  // setTimeout respawn — not the lazy spawn from this entrypoint.
  if (state.childCrashed) return;
  // Held for a lock: a start now would fork a child that opens the databases
  // the lock is closing. `resumeProcessor` starts it.
  if (state.suspended) {
    log.debug('Not starting the processor: it is suspended until the instance is unlocked');
    return;
  }
  // A stop still draining: start again once it has finished.
  if (state.stopping) {
    log.debug('Processor start requested while a stop is draining; starting once it finishes');
    const startAgain = () => ensureProcessorRunning();
    void state.stopping.then(startAgain, startAgain);
    return;
  }
  if (state.stopped) {
    log.debug('Starting the processor again after a deliberate stop');
    state.stopped = false;
  }
  if (!state.child) {
    if (!pepperAvailable()) {
      log.debug('Deferring background-job child until the encryption key is resolved');
      return;
    }
    // The child loads the plugins for itself, with the saved on/off choices
    // it reads from the database. Until this process's start-up has run its
    // migrations that database is not ready to be read, so the child waits:
    // start-up starts the processor when it reaches its schedulers, and the
    // jobs queued meanwhile are claimed then.
    if (startupState.areStartupMigrationsPending()) {
      log.debug('Deferring background-job child until start-up has run its database migrations');
      return;
    }
    spawnChild();
    startDispatcher();
  }
  dispatcherWake();
}

/**
 * Stop the processor on request (the Tasks Queue's Stop Queue): stop
 * claiming, let the child finish its in-flight jobs the way the shutdown drain
 * does, and hand back through the ordinary failure path whatever it did not
 * finish. The stop lasts until the processor is started again
 * (`ensureProcessorRunning`); its exit neither respawns the child nor counts
 * against the crash budget. Resolves once the child is gone.
 */
export function stopProcessor(): Promise<void> {
  if (process.env.QUILLTAP_JOB_CHILD === '1') return Promise.resolve();

  const state = getState();
  if (state.stopping) return state.stopping;
  state.stopped = true;
  stopDispatcher();

  const child = state.child;
  if (!child || child.killed) {
    log.debug('Processor stopped; no background-job child was running');
    return Promise.resolve();
  }

  state.stoppedChild = child;
  const closed = childClosed(child);
  const stopping = (async () => {
    let gone = await drainChild(child, closed, 'stop');
    if (!gone) gone = await settlesWithin(closed, CHILD_KILL_GRACE_MS);
    if (!gone) {
      // SIGTERM is the child's to answer and SIGKILL is not. A stop that left
      // the child alive would leave its database handles open behind a caller
      // that was told the child had gone.
      log.warn('Background-job child outlived SIGTERM; killing it outright', { pid: child.pid });
      child.kill('SIGKILL');
      gone = await settlesWithin(closed, CHILD_KILL_GRACE_MS);
    }
    if (!gone) {
      log.error('Background-job child is still running after SIGKILL', { pid: child.pid });
    }
    await abandonInFlightJobs('The Tasks Queue was stopped before the job finished');
    log.info('Processor stopped on request', { childGone: gone });
  })().finally(() => {
    state.stopping = null;
  });
  state.stopping = stopping;
  trackParentWork(stopping);
  return stopping;
}

/**
 * Stop the processor because the instance is being locked, and hold it
 * stopped. The job child has its own keyed handles on all three databases and
 * a copy of the key in its environment, so a lock that left it running would
 * lock only this process.
 *
 * Call it BEFORE the databases are suspended: it stops the child the way
 * `stopProcessor` does, then waits for this process to finish applying what
 * the child's jobs wrote and for the post-commit hooks those applies started,
 * all of which need the databases open. Resolves once nothing here will touch
 * a database again.
 *
 * Unlike a plain stop, no start gets through until {@link resumeProcessor}.
 * An enqueue or a poll that wakes the processor in the moment between the
 * child's exit and the key leaving memory would otherwise fork a new child
 * with the key.
 */
export async function suspendProcessor(): Promise<void> {
  if (process.env.QUILLTAP_JOB_CHILD === '1') return;

  const state = getState();
  state.suspended = true;
  log.info('Suspending the background-job processor for a lock');
  await stopProcessor();
  await settleParentWork();
  log.info('Background-job processor suspended', { childGone: !state.child });
}

/**
 * End a {@link suspendProcessor} and start the processor again. A no-op when
 * the processor was never suspended (a start that began locked: start-up
 * itself starts the processor once the key arrives).
 */
export function resumeProcessor(): void {
  if (process.env.QUILLTAP_JOB_CHILD === '1') return;

  const state = getState();
  if (!state.suspended) return;
  state.suspended = false;
  log.info('Resuming the background-job processor after an unlock');
  ensureProcessorRunning();
}

export function isProcessorRunning(): boolean {
  if (process.env.QUILLTAP_JOB_CHILD === '1') return false;
  const state = getState();
  return !!state.child && !state.child.killed;
}

export function getProcessorStatus(): {
  running: boolean;
  processing: boolean;
  inFlight: number;
  childCrashed: boolean;
} {
  if (process.env.QUILLTAP_JOB_CHILD === '1') {
    return { running: false, processing: false, inFlight: 0, childCrashed: false };
  }
  const state = getState();
  const snapshot = getDispatcherSnapshot();
  return {
    running: isProcessorRunning(),
    processing: snapshot.inFlight > 0,
    inFlight: snapshot.inFlight,
    childCrashed: state.childCrashed,
  };
}

export function wakeProcessor(): void {
  if (process.env.QUILLTAP_JOB_CHILD === '1') return;
  ensureProcessorRunning();
}

/**
 * Forward a cache invalidation to the child, if alive. Used by parent-side
 * code that mutates state the child caches (vector store, mount-chunk
 * cache).
 */
export function notifyChild(target: 'vectorStore' | 'mountPoint', key: string): void {
  sendToChild({ type: 'invalidate', target, key });
}

/**
 * Hand the child the vectors and tiers of memory rows the parent just wrote,
 * so its cache for the character is patched rather than dropped (dropping it
 * would also discard in-place updates a running child job made).
 */
export function patchChildMemoryIndex(
  characterId: string,
  entries: Array<{ id: string; embedding: Float32Array; tier: 'hot' | 'cold' }>,
): void {
  if (entries.length === 0) return;
  sendToChild({ type: 'memory-index-patch', characterId, entries });
}

/**
 * Send a message to the child. Returns false if the child isn't alive.
 */
export function sendToChild(msg: ParentToChildMessage): boolean {
  const state = getState();
  if (!state.child || state.child.killed) return false;
  try {
    state.child.send(msg);
    return true;
  } catch (err) {
    log.warn('Failed to send IPC message to child', {
      type: msg.type,
      error: getErrorMessage(err),
    });
    return false;
  }
}
