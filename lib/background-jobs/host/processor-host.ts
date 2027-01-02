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
 *     Queue), which is neither a crash nor a reason to respawn, and for a
 *     lock or a wipe, which also hold it stopped
 *   - let the jobs that run in this process end at the same moments
 *     (`server-runner.ts`); a crash or a code restart of the child leaves
 *     them alone
 *
 * The live `ChildProcess` and the dispatcher state are on `globalThis`, so
 * one child serves the process however many copies of this module there are:
 * the development server re-evaluates a changed module (server/dev.mts), and
 * without that every save would spawn a new child while leaving the previous
 * one orphaned. In development the child itself is restarted when a source
 * file changes ({@link restartJobChildForCodeChange}), since it loads its
 * own copy of the code.
 */

import { fork, type ChildProcess } from 'child_process';
import path from 'path';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import {
  ChildCacheTarget,
  ChildToParentMessage,
  ParentToChildMessage,
  isChildToParentMessage,
  describeIpcMessage,
} from '../ipc-types';
import {
  startDispatcher,
  stopDispatcher,
  dispatcherWake,
  getDispatcherSnapshot,
  handleChildJobResult,
  applyAlwaysWrite,
  abandonInFlightJobs,
  returnInFlightJobsToQueue,
  handBackWhenAsked,
  getInFlightJobIds,
  settlePostCommitWork,
} from './job-dispatcher';
import { dispatchHostRpc } from './host-rpc-dispatcher';
import { drainServerJobs, hasServerJobs, serverJobs } from './server-runner';
import {
  CHILD_DRAIN_TIMEOUT_MS, CHILD_KILL_GRACE_MS, CHILD_SHUTDOWN_KILL_GRACE_MS, settlesWithin, STOP_REASONS,
} from './stop-limits';
import { nextEventLoopTurn } from '@/lib/database/connection-turn';
import { applyChildActivityDelta, resetChildActivity } from '../activity-registry';
import type { SuspensionHolder } from '../interval-scheduler';
import { applyChildAgentRun, resetChildAgentRuns } from '@/lib/agent-runs/registry';
import { registerShutdownDrain } from '@/lib/process-lifecycle';
import { startupState } from '@/lib/startup/startup-state';
import { isJobChild, jobChildEnvironment } from '@/lib/process/runtime';

const log = logger.child({ module: 'jobs:processor-host' });

export { CHILD_DRAIN_TIMEOUT_MS };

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
  /**
   * Every child forked whose 'close' has not come: it may still be running, or
   * have a result on its channel that this process has not read.
   */
  openChildren?: Set<ChildProcess>;
  /** The deliberate stop in progress, if any. */
  stopping?: Promise<void> | null;
  /** The wait of a deliberate stop for the jobs in this process, if one is on. */
  stoppingServerJobs?: Promise<boolean> | null;
  /**
   * Who holds the processor stopped (`suspendProcessor`: a lock, a wipe).
   * Unlike a plain stop, no start reaches it until the last of them has let
   * go (`resumeProcessor`).
   */
  holders?: Set<SuspensionHolder>;
  /**
   * The processor is due to run once nothing holds it: it ran when the first
   * holder stopped it, or a start was asked for since. Stop Queue clears it.
   */
  startWhenReleased?: boolean;
  /** A crashed child's respawn is waiting out its backoff. */
  respawnDue?: boolean;
  /** A development restart for a code change in progress, if any. */
  codeRestart?: Promise<void> | null;
  /** Another code change arrived while {@link HostState.codeRestart} ran. */
  codeRestartAgain?: boolean;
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

/** The holders of the processor. A state object of an earlier build has none. */
function getHolders(): Set<SuspensionHolder> {
  return (getState().holders ??= new Set());
}

/** The children that have not closed. A state object of an earlier build has none. */
function getOpenChildren(): Set<ChildProcess> {
  return (getState().openChildren ??= new Set());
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

/** Where the job child's code is, and the Node flags it needs to run. */
export interface JobChildEntry {
  /** The file `fork` runs. */
  entry: string;
  /** The child's `execArgv`. */
  execArgv: string[];
}

/**
 * The job child's entry, the one place that decides it
 * (docs/developer/features/v5-0-server.md §5.7). Paths are from the working
 * directory, the app root wherever Quilltap runs.
 *
 * - **Production** (`NODE_ENV=production`, which the tarball's `server.js`
 *   and `npm start` set): the bundle `vite build --app` writes beside the
 *   server, `dist/server/child-entry.mjs`, run by plain Node.
 * - **Development and everything else**: the TypeScript source, run through
 *   tsx (`--import tsx`), stated here rather than inherited from the parent's
 *   flags.
 *
 * No existence check: a missing file fails the fork, which the exit handler
 * reports and counts as a crash.
 */
export function jobChildEntry(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): JobChildEntry {
  if (env.NODE_ENV === 'production') {
    return { entry: path.join(cwd, 'dist', 'server', 'child-entry.mjs'), execArgv: [] };
  }
  return {
    entry: path.join(cwd, 'lib', 'background-jobs', 'child', 'child-entry.ts'),
    execArgv: ['--import', 'tsx'],
  };
}

function spawnChild(): ChildProcess {
  const state = getState();
  if (state.child && !state.child.killed) {
    return state.child;
  }
  state.spawning = true;

  const { entry, execArgv } = jobChildEntry();
  log.info('Spawning background-job child', { entry, execArgv, pid: process.pid });

  const child = fork(entry, [], {
    env: {
      ...process.env,
      ...jobChildEnvironment(),
    },
    execArgv,
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    // Advanced serialization (V8 structured-clone) preserves typed arrays
    // (Float32Array embeddings), Buffers, and Maps over IPC. The default
    // 'json' serialization would mangle Float32Array into a plain object
    // which then fails Zod validation in the parent's write applier.
    serialization: 'advanced',
  });

  state.child = child;
  state.spawning = false;
  getOpenChildren().add(child);

  child.on('message', handleChildMessage);
  child.on('close', () => getOpenChildren().delete(child));

  // Whether this child has been asked to go, by a shutdown or a deliberate
  // stop. Its exit, and a message it was too far gone to read (`write EPIPE`),
  // are then expected and logged at debug. Remembered past the exit, which
  // clears `stoppedChild`: a failed write can surface after it.
  let exitedAsAsked = false;
  const askedToGo = () => exitedAsAsked || state.shuttingDown || state.stoppedChild === child;

  child.on('error', err => {
    const meta = { error: getErrorMessage(err) };
    if (askedToGo()) log.debug('Child process error while it was stopping', meta);
    else log.error('Child process error', meta);
  });

  child.on('exit', (code, signal) => {
    exitedAsAsked = askedToGo();
    if (exitedAsAsked) log.debug('Child process exited as asked', { code, signal });
    else log.warn('Child process exited', { code, signal });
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
      if (!state.stopped) {
        // It outlived its stop, and a start came while it lingered, which
        // could not fork a second child beside it.
        log.debug('Background-job child gone late; starting the processor that was asked for meanwhile');
        ensureProcessorRunning();
        return;
      }
      log.debug('Background-job child stopped on request; not respawning');
      return;
    }

    // Not an orderly exit: the jobs it was running die with it. Stop claiming
    // (a claim now could only fail against no child; the respawn restarts the
    // dispatcher) and hand those jobs back once the IPC channel has closed, so
    // a result the child sent just before it died is applied, not abandoned.
    stopDispatcher();
    // Tracked from here, not from the close: a suspension that begins between
    // the two waits for those results as well.
    const lostJobIds = getInFlightJobIds();
    trackParentWork(new Promise<void>((resolve, reject) => {
      child.once('close', () => {
        abandonInFlightJobs(
          `Background-job child exited (code ${code ?? 'none'}, signal ${signal ?? 'none'}) before the job finished`,
          lostJobIds,
        ).then(() => resolve(), reject);
      });
    }));

    if (code !== 0) {
      recordRestart();
      if (shouldGiveUp()) {
        state.childCrashed = true;
        log.error('Child crashed too often; giving up. Restart the server to retry.', {
          crashCount: state.restartTimestamps.length,
        });
        return;
      }
      state.respawnDue = true;
      setTimeout(() => {
        state.respawnDue = false;
        if (!state.shuttingDown && !state.stopped && !state.child) {
          if (!pepperAvailable()) {
            log.debug('Not respawning background-job child: encryption key not resolved yet');
            return;
          }
          log.info('Respawning background-job child after crash backoff', {
            backoffMs: RESTART_BACKOFF_MS,
          });
          spawnChild();
          startDispatcher(isProcessorRunning);
        }
      }, RESTART_BACKOFF_MS);
    }
  });

  registerChildShutdownDrain();
  return child;
}

function handleChildMessage(raw: unknown): void {
  if (!isChildToParentMessage(raw)) {
    log.warn('Child sent malformed IPC message', describeIpcMessage(raw));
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
    case 'always-write':
      // Tracked like a result, so that a shutdown and a wipe wait for it.
      trackParentWork(
        applyAlwaysWrite(msg).catch(err => {
          log.error('Failed to apply a write sent at once', {
            jobId: msg.jobId,
            method: msg.write.method,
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
      // It writes and does real I/O, so it begins in an event-loop turn of its
      // own, never between two awaits of a job's writes being applied. Tracked
      // from here, so that shutdown waits for one that has not begun.
      trackParentWork(
        nextEventLoopTurn()
          .then(() => dispatchHostRpc(msg))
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
 * Ask `child` to finish its in-flight jobs and wait for `closed` — 'close',
 * not 'exit': it fires once the process has exited AND its IPC channel has
 * closed, so every `job-result` the child sent has been read and its apply is
 * in `pendingParentWork` by then. Kills it with SIGKILL after
 * {@link CHILD_DRAIN_TIMEOUT_MS}: the child ignores the stop signals, which
 * reach it when its whole process group is signalled. Nothing is lost by it
 * that the jobs' hand-back does not cover, since the child only reads the
 * databases. Resolves true when it finished in time.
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
  child.kill('SIGKILL');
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
 * applies started. The jobs in this process are let end in the same time.
 * Resolves only once nothing here will touch a database again, which is what
 * lets the teardown close them. The one exception is a handler in this process
 * that did not stop when told to: its job has been handed back.
 */
export async function drainJobChildForShutdown(): Promise<void> {
  getState().shuttingDown = true;
  stopDispatcher();
  await Promise.all([drainChildForShutdown(), drainServerJobs('shutdown')]);
  await settleParentWork();
  log.debug('Background-job child drained for shutdown');
}

async function drainChildForShutdown(): Promise<void> {
  const state = getState();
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
      log.warn('Background-job child had not closed after being killed; abandoning its jobs anyway', { pid: child.pid });
    }
  } else {
    log.debug('No background-job child to drain');
  }

  // Hand back whatever the child did not finish, as a stop and a crash do.
  // Left PROCESSING, the next start's orphan reset would mark it DEAD and it
  // would never be retried (#436).
  await abandonInFlightJobs(STOP_REASONS.shutdown);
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
  if (isJobChild()) return;

  const state = getState();
  if (state.shuttingDown) return;
  // If the exit handler already gave up after RESTART_CAP failures, don't let
  // a fresh enqueue silently respawn. Without this, every enqueueJob() call
  // re-enters the crash loop because the give-up path only suppresses the
  // setTimeout respawn — not the lazy spawn from this entrypoint.
  if (state.childCrashed) {
    // No claim loop will start, and with it no sweep. Not while it is held: a
    // lock closes the databases and a wipe empties them.
    if (getHolders().size === 0) trackParentWork(handBackWhenAsked());
    return;
  }
  // Held: a start now would fork a child that opens the databases a lock is
  // closing, or claims jobs while a wipe empties them. `resumeProcessor`
  // starts it.
  if (getHolders().size > 0) {
    log.debug('Not starting the processor: it is held', { holders: [...getHolders()] });
    state.startWhenReleased = true;
    return;
  }
  // A stop still draining: start again once it has finished.
  const stopping = state.stopping ?? state.stoppingServerJobs;
  if (stopping) {
    log.debug('Processor start requested while a stop is draining; starting once it finishes');
    const startAgain = () => ensureProcessorRunning();
    void stopping.then(startAgain, startAgain);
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
    startDispatcher(isProcessorRunning);
  }
  dispatcherWake();
}

/**
 * Stop the processor on request (the Tasks Queue's Stop Queue): stop
 * claiming, let the child finish its in-flight jobs the way the shutdown drain
 * does, and the server its own, and hand back through the ordinary failure path whatever it did not
 * finish. The stop lasts until the processor is started again
 * (`ensureProcessorRunning`); its exit neither respawns the child nor counts
 * against the crash budget. While something holds the processor
 * ({@link suspendProcessor}), it also cancels the start due at the release.
 * Resolves once the child is gone, or has been killed and given a moment to go,
 * and the jobs in this process have ended or been handed back.
 */
export async function stopProcessor(): Promise<void> {
  const holders = getHolders();
  if (holders.size > 0 && !isJobChild()) {
    log.debug('Processor stopped on request while it is held; it stays stopped after the release', { holders: [...holders] });
    getState().startWhenReleased = false;
  }
  await Promise.all([
    stopChild(() => abandonInFlightJobs(STOP_REASONS.stop), 'Processor stopped on request'),
    stopServerJobs('stop'),
  ]);
}

/**
 * Let the jobs in this process end for a deliberate stop. Call it after
 * {@link stopChild}, which stops the claim loop. No start gets through until it
 * resolves: a job claimed meanwhile would be told to stop with the others.
 */
function stopServerJobs(purpose: 'stop' | 'suspend'): Promise<boolean> {
  if (isJobChild() || !hasServerJobs()) return Promise.resolve(true);
  const state = getState();
  const stopping = drainServerJobs(purpose).finally(() => {
    if (state.stoppingServerJobs === stopping) state.stoppingServerJobs = null;
  });
  state.stoppingServerJobs = stopping;
  return stopping;
}

/**
 * Stop the claim loop and the child the way {@link stopProcessor} describes,
 * then hand back what the child did not finish with `handBack`.
 */
function stopChild(handBack: () => Promise<unknown>, doneMessage: string): Promise<void> {
  if (isJobChild()) return Promise.resolve();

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
      // Its database handles are still open behind a caller that is about to
      // be told the child has gone.
      log.error('Background-job child is still running after SIGKILL', { pid: child.pid });
    }
    await handBack();
    log.info(doneMessage, { childGone: gone });
  })().finally(() => {
    state.stopping = null;
  });
  state.stopping = stopping;
  trackParentWork(stopping);
  return stopping;
}

/** How often a code-change restart looks again for the child to be idle. */
export const CODE_RESTART_IDLE_POLL_MS = 250;

/** True while nothing but a code-change restart has a claim on the processor. */
function runningForCodeRestart(child: ChildProcess): boolean {
  const state = getState();
  return state.child === child && !child.killed &&
    !state.shuttingDown && getHolders().size === 0 && !state.stopped && !state.stopping;
}

/**
 * Restart the job child so it runs the code now on disk. Development only:
 * `server/dev.mts` calls it when the dev server's watcher sees a change to
 * source the child may have loaded, because the child loaded its own copy of
 * that code when it was forked and the dev server's reload does not reach it.
 *
 * **A code change costs no job anything.** The claim loop stops, and the
 * restart waits, with no time limit, for the jobs the child is running to
 * finish and their writes to be applied; only then is the idle child stopped
 * and a new one forked from the new code. Anything still in flight at that
 * point (a race the stopped claim loop should rule out) goes back to the queue
 * as it was, through `returnInFlightJobsToQueue`: no attempt spent, nothing
 * failed or dead, no autonomous-turn failure reconciliation. Until the
 * restart, the old child finishes its work on the old code and no new job is
 * claimed.
 *
 * Changes that arrive during a restart are gathered into one more restart
 * after it. Does nothing when no child is running, or when the processor is
 * stopped, suspended, stopping or shutting down, and gives way to any of those
 * that begins while it waits: a later start forks a child from the new code
 * anyway.
 */
export function restartJobChildForCodeChange(changedFiles: string): Promise<void> {
  if (isJobChild()) return Promise.resolve();
  const state = getState();
  if (state.codeRestart) {
    log.debug('Code change during a background-job child restart; restarting once more after it', { changedFiles });
    state.codeRestartAgain = true;
    return state.codeRestart;
  }
  const restart = (async () => {
    let files = changedFiles;
    do {
      state.codeRestartAgain = false;
      await restartIdleChildForCodeChange(files);
      files = 'further changes made during the restart';
    } while (state.codeRestartAgain);
  })().finally(() => {
    state.codeRestart = null;
  });
  state.codeRestart = restart;
  return restart;
}

async function restartIdleChildForCodeChange(changedFiles: string): Promise<void> {
  const state = getState();
  const child = state.child;
  if (!child || !runningForCodeRestart(child)) {
    log.debug('Not restarting the background-job child for a code change: no child is running for it', {
      changedFiles,
    });
    return;
  }

  stopDispatcher();
  if (getInFlightJobIds().length > 0) {
    log.info('Code change: waiting for the background-job child to finish its jobs before restarting it', {
      changedFiles,
      inFlight: getInFlightJobIds(),
    });
  }
  while (getInFlightJobIds().length > 0) {
    if (!runningForCodeRestart(child)) {
      // A stop, a lock, shutdown or a crash took over; each owns the claim
      // loop from here, and whatever forks next runs the new code.
      log.debug('Background-job child restart for a code change given up: the processor changed state', {
        changedFiles,
      });
      return;
    }
    await new Promise<void>(resolve => setTimeout(resolve, CODE_RESTART_IDLE_POLL_MS));
  }
  if (!runningForCodeRestart(child)) {
    log.debug('Background-job child restart for a code change given up: the processor changed state', {
      changedFiles,
    });
    return;
  }
  // Results the child sent are applied before it goes.
  await settleParentWork();

  log.info('Restarting the background-job child for a code change', { changedFiles });
  await stopChild(
    () => returnInFlightJobsToQueue('The background-job child was restarted for a code change'),
    'Background-job child stopped for a code change',
  );
  ensureProcessorRunning();
}

/**
 * Stop the processor and hold it stopped, for a lock or for a wipe
 * (`withJobsSuspended`, `suspension.ts`). The job child has its own keyed
 * handles on all three databases and a copy of the key in its environment, so
 * a lock that left it running would lock only this process. And a job that
 * ran through a wipe would write what it made of the old data into the new.
 *
 * Call it BEFORE the databases are closed or emptied: it stops the child the way
 * `stopProcessor` does, then waits for this process to finish applying what
 * the child's jobs wrote and for the post-commit hooks those applies started,
 * all of which need the databases open.
 *
 * Resolves true once no child is left and nothing here will touch a database
 * again. Resolves false when a child is still there although it was killed:
 * it can then still ask for a host call or send a write that travels at once,
 * which this process would carry out. Also when a job in this process runs on
 * although it was told to stop, since its writes land at once. The hold is in place either way. A wipe
 * must not begin on false; a lock goes on.
 *
 * Unlike a plain stop, no start gets through until every holder has called
 * {@link resumeProcessor}: a lock and a restore cannot release each other.
 * An enqueue or a poll that wakes the processor in the moment between the
 * child's exit and the key leaving memory would otherwise fork a new child
 * with the key.
 */
export async function suspendProcessor(holder: SuspensionHolder): Promise<boolean> {
  // The job child has no processor to stop, and cannot stop the server's.
  if (isJobChild()) return false;

  const state = getState();
  const holders = getHolders();
  if (holders.size === 0) {
    state.startWhenReleased = !state.stopped && (!!state.child || !!state.respawnDue);
  }
  holders.add(holder);
  log.info('Suspending the background-job processor', { holder, startWhenReleased: state.startWhenReleased });
  // Not `stopProcessor`: that is Stop Queue, which cancels the start at the release.
  await Promise.all([
    stopChild(() => abandonInFlightJobs(STOP_REASONS.suspend), 'Processor stopped for a suspension'),
    stopServerJobs('suspend'),
  ]);
  // Asked before the wait: what a child sent before it closed is in
  // `pendingParentWork` by then, so the wait covers it. One that closes during
  // the wait needs another.
  let childGone = getOpenChildren().size === 0;
  await settleParentWork();
  if (!childGone && getOpenChildren().size === 0) {
    childGone = true;
    await settleParentWork();
  }
  const jobsEnded = !hasServerJobs();
  if (childGone && jobsEnded) log.info('Background-job processor suspended', { holder });
  else log.warn('Background-job processor held, but not everything it ran has gone', { holder, childGone, jobsEnded });
  return childGone && jobsEnded;
}

/**
 * End one holder's {@link suspendProcessor}. When it was the last, start the
 * processor again if it was running when it was stopped or a start was asked
 * for since; a queue that was stopped on purpose stays stopped. A no-op for a
 * holder that holds nothing (a start that began locked: start-up itself
 * starts the processor once the key arrives).
 */
export function resumeProcessor(holder: SuspensionHolder): void {
  if (isJobChild()) return;

  const state = getState();
  const holders = getHolders();
  if (!holders.delete(holder)) return;
  if (holders.size > 0) {
    log.debug('The background-job processor stays stopped: something else holds it', { holder, holders: [...holders] });
    return;
  }
  const start = state.startWhenReleased === true;
  state.startWhenReleased = false;
  log.info('Background-job processor released', { holder, starting: start });
  if (start) ensureProcessorRunning();
}

export function isProcessorRunning(): boolean {
  if (isJobChild()) return false;
  const state = getState();
  return !!state.child && !state.child.killed;
}

export function getProcessorStatus(): {
  running: boolean;
  processing: boolean;
  inFlight: number;
  childCrashed: boolean;
} {
  if (isJobChild()) {
    return { running: false, processing: false, inFlight: 0, childCrashed: false };
  }
  const state = getState();
  const inFlight = getDispatcherSnapshot().inFlight + serverJobs().length;
  return {
    running: isProcessorRunning(),
    processing: inFlight > 0,
    inFlight,
    childCrashed: state.childCrashed,
  };
}

export function wakeProcessor(): void {
  if (isJobChild()) return;
  ensureProcessorRunning();
}

/**
 * Forward a cache invalidation to the child, if alive. Used by parent-side
 * code that mutates state the child caches (vector store, mount-chunk
 * cache, frozen memory archives).
 */
export function notifyChild(target: ChildCacheTarget, key: string): void {
  sendToChild({ type: 'invalidate', target, key });
}

/**
 * Hand the child the vectors and tiers of memory rows the parent just wrote,
 * so its cache for the character is patched rather than dropped and read again.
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
