/**
 * How the server process stops.
 *
 * This module owns the stop signals (SIGTERM, SIGINT, and SIGHUP, which a
 * closed terminal window sends) and the fatal handlers
 * (`uncaughtException`, `unhandledRejection`), and every way out runs the same
 * steps in the same order:
 *
 *   1. **Drain.** Every registered drain runs, all at once: the HTTP server
 *      stops accepting and lets in-flight requests finish (`server/main.ts`); the
 *      job child finishes its in-flight jobs and the parent applies their
 *      writes (`processor-host.ts`); the filesystem watchers stop, so no
 *      debounce timer reaches for a closed database
 *      (`lib/startup/watcher-shutdown.ts`); work that waits for a debounce
 *      timer runs at once (`lib/process/deferred-work.ts`). The phase ends when every drain has
 *      settled or after {@link SHUTDOWN_DRAIN_TIMEOUT_MS}, whichever is first.
 *   2. **Teardown.** The databases close in their one order and the instance
 *      lock is released: the function registered with
 *      {@link registerDatabaseTeardown}. Start-up puts a provisional one in
 *      an empty slot the moment it claims the lock (close the migration
 *      connection, release the lock: `lib/startup/startup-teardown.ts`); the
 *      SQLite backend replaces it when it connects. It runs once and never
 *      throws.
 *   3. **Flush and exit.** The lines still queued for the log files are
 *      written synchronously ({@link exitProcess}), then the process exits:
 *      code 0 when every drain finished in time, 1 otherwise.
 *
 * A server that cannot have its port leaves the same way, with code 1
 * (`server/main.ts`).
 *
 * A second stop signal cuts the drain short, unless either of the two is
 * SIGHUP ({@link shutDownGracefully}). A fatal error skips the drain
 * altogether (the process's state is no longer to be trusted), and so do the
 * instance-lock heartbeat when it finds the lock taken, a start-up failure
 * and `server/main.ts` failing to start: all of them go through
 * {@link tearDownAndExit}, which runs the teardown at once and exits 1.
 *
 * Before this module the database client closed the databases and deleted the
 * lock file the moment the signal arrived, while `server/main.ts` let requests run
 * on for five seconds and the job host gave its child five more: a request in
 * that window reopened the main database with no lock held, and a job that
 * finished during the child's drain had nowhere to write (#411).
 *
 * The forked job child never installs these handlers: the parent tells it when
 * to stop, over IPC.
 *
 * Light on purpose — it imports only the logger and its file transport —
 * because `server/main.ts` imports it and holds that copy for the life of the
 * process, while the development server re-runs a changed module for everyone
 * else: two instances in one process, so every piece of state lives on
 * `globalThis`.
 *
 * @module process-lifecycle
 */

import { logger } from '@/lib/logger';
import { flushFileTransportsSync } from '@/lib/logging/transports/file';
import { getErrorMessage } from '@/lib/error-utils';
import { isJobChild } from '@/lib/process/runtime';

const log = logger.child({ module: 'process-lifecycle' });

/**
 * How long the drain phase may take before the teardown runs regardless.
 * The five seconds `server/main.ts` has always allowed in-flight requests.
 */
export const SHUTDOWN_DRAIN_TIMEOUT_MS = 5_000;

/**
 * A repeat of the signal that began the shutdown, arriving within this long,
 * is the same stop delivered twice, not a second one: a Ctrl-C reaches every
 * process in the terminal's foreground group, the launcher and the server it
 * forked alike, so a launcher that also forwarded it would otherwise force
 * the exit and skip the drains. (`quilltap start` no longer forwards it; this
 * is the defence for any launcher that does.)
 */
export const SIGNAL_REPEAT_WINDOW_MS = 100;

/** What closing the terminal the server runs in sends. */
const TERMINAL_CLOSED: NodeJS.Signals = 'SIGHUP';

/** Work that must finish before the databases close. Should not reject; a rejection is logged. */
export type ShutdownDrain = () => Promise<void>;

/** Closes the databases and releases the instance lock. Must not throw; a throw is logged. */
export type DatabaseTeardown = (reason: string) => void;

// ============================================================================
// State (on globalThis: two module instances share it — see the module doc)
// ============================================================================

interface ProcessLifecycleState {
  drains: Map<string, ShutdownDrain>;
  teardown: DatabaseTeardown | null;
  handlersInstalled: boolean;
  shuttingDown: boolean;
  tornDown: boolean;
  /** The reason the graceful shutdown began with, and when. */
  shutdownReason?: string;
  shutdownStartedAt?: number;
}

declare global {
  var __quilltapProcessLifecycle: ProcessLifecycleState | undefined;
}

function getState(): ProcessLifecycleState {
  globalThis.__quilltapProcessLifecycle ??= {
    drains: new Map(),
    teardown: null,
    handlersInstalled: false,
    shuttingDown: false,
    tornDown: false,
  };
  return globalThis.__quilltapProcessLifecycle;
}

// ============================================================================
// Registration
// ============================================================================

/**
 * Register work that must finish before the databases close. A drain
 * registered again under the same name replaces the earlier one.
 */
export function registerShutdownDrain(name: string, drain: ShutdownDrain): void {
  getState().drains.set(name, drain);
  log.debug('Shutdown drain registered', { name });
}

/**
 * Register the teardown: close every database and release the instance lock.
 * One slot, and the last registration wins: start-up fills it when it claims
 * the lock, and the SQLite backend replaces that each time it connects in the
 * parent.
 */
export function registerDatabaseTeardown(teardown: DatabaseTeardown): void {
  getState().teardown = teardown;
  log.debug('Database teardown registered');
}

/**
 * Fill the teardown slot only while it is empty. Start-up's provisional
 * teardown goes in this way, so that start-up running again in a process whose
 * backend has already registered its own (the deferred start-up after an
 * unlock) never displaces the backend's.
 *
 * @returns true when it was registered
 */
export function registerProvisionalDatabaseTeardown(teardown: DatabaseTeardown): boolean {
  const state = getState();
  if (state.teardown) {
    log.debug('Provisional database teardown not registered: a teardown is already registered');
    return false;
  }
  state.teardown = teardown;
  log.debug('Provisional database teardown registered');
  return true;
}

// ============================================================================
// The steps
// ============================================================================

/**
 * Run the registered teardown, once per process. Never throws. Called by
 * every way out: after the drain, and through {@link tearDownAndExit}.
 */
export function runProcessTeardown(reason: string): void {
  const state = getState();
  if (state.tornDown) {
    log.debug('Process teardown already ran', { reason });
    return;
  }
  state.tornDown = true;

  const teardown = state.teardown;
  if (!teardown) {
    log.debug('No database teardown registered; nothing to close', { reason });
    return;
  }

  log.debug('Running process teardown', { reason });
  try {
    teardown(reason);
  } catch (error) {
    log.error('Process teardown threw', { reason, error: getErrorMessage(error) });
  }
}

/**
 * Run every registered drain at once and wait for all of them, up to
 * `timeoutMs`. A drain that rejects is logged and counts as finished.
 *
 * @returns true when every drain finished in time
 */
async function runDrains(timeoutMs: number): Promise<boolean> {
  const drains = [...getState().drains];
  if (drains.length === 0) {
    log.debug('No shutdown drains registered');
    return true;
  }

  const pending = new Set(drains.map(([name]) => name));
  const all = Promise.all(
    drains.map(async ([name, drain]) => {
      const startedAt = Date.now();
      log.debug('Shutdown drain started', { name });
      try {
        await drain();
        log.debug('Shutdown drain finished', { name, ms: Date.now() - startedAt });
      } catch (error) {
        log.warn('Shutdown drain failed', { name, error: getErrorMessage(error) });
      } finally {
        pending.delete(name);
      }
    }),
  );

  // Not unref'd: the deadline must fire even if nothing else holds the loop open.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs);
  });
  const outcome = await Promise.race([all.then(() => 'drained' as const), deadline]);
  clearTimeout(timer);

  if (outcome === 'timeout') {
    log.warn('Shutdown timed out, forcing exit', { timeoutMs, pending: [...pending] });
    return false;
  }
  return true;
}

/**
 * The last step of every way out. The file log appends asynchronously, so
 * whatever was logged in this turn (the reason for a fatal exit, above all) is
 * lost unless it is written before `process.exit` (#943). Log nothing between
 * the two. Synchronous, so nothing else runs in a process that must stop.
 */
function exitProcess(code: number): void {
  flushFileTransportsSync();
  process.exit(code);
}

/**
 * The graceful way out: drain, tear down, exit. What a stop signal runs.
 * A second call while the first is draining forces the exit at once, except:
 *
 * - a repeat of the first signal within {@link SIGNAL_REPEAT_WINDOW_MS}, which
 *   is one stop delivered twice and is ignored;
 * - when the first or the second is SIGHUP. Closing a terminal window reaches
 *   the server more than once and under two names: from the terminal, from the
 *   launcher, and from `npm run dev`'s supervisor as SIGTERM, in any order and
 *   some time apart. It is one stop, and nobody is left at the terminal to ask
 *   for a faster one; the drain window bounds it.
 *
 * `exitCode` is the code after a drain that finished in time.
 */
export async function shutDownGracefully(reason: string, { exitCode = 0 }: { exitCode?: number } = {}): Promise<void> {
  const state = getState();
  if (state.shuttingDown) {
    const sinceStart = Date.now() - (state.shutdownStartedAt ?? 0);
    const terminalClosed = reason === TERMINAL_CLOSED || state.shutdownReason === TERMINAL_CLOSED;
    if (terminalClosed || (reason === state.shutdownReason && sinceStart < SIGNAL_REPEAT_WINDOW_MS)) {
      log.debug('Ignoring a repeat of the stop signal already being handled', { signal: reason, sinceStartMs: sinceStart });
      return;
    }
    log.warn('Forced exit on second signal', { signal: reason });
    tearDownAndExit(`forced: ${reason}`);
    return;
  }
  state.shuttingDown = true;
  state.shutdownReason = reason;
  state.shutdownStartedAt = Date.now();
  log.info('Shutting down', { signal: reason });

  const drained = await runDrains(SHUTDOWN_DRAIN_TIMEOUT_MS);
  runProcessTeardown(reason);
  const code = drained ? exitCode : 1;
  log.debug('Exiting after shutdown', { reason, exitCode: code });
  exitProcess(code);
}

/**
 * The way out with no drain: tear down at once and exit 1. A fatal error, a
 * second stop signal, a shutdown that failed, the instance lock lost, a
 * start-up that must not serve (`lib/startup/exit-after-failed-startup.ts`),
 * and `server/main.ts` failing to start (a start-up that rejects included). Nothing else calls `process.exit` on the server's way out.
 */
export function tearDownAndExit(reason: string): void {
  log.debug('Tearing down and exiting at once', { reason, exitCode: 1 });
  runProcessTeardown(reason);
  exitProcess(1);
}

// ============================================================================
// Fatal-error handlers
// ============================================================================

/**
 * What an uncaught exception does: keep running for the kinds a single request
 * can cause, otherwise close the databases and exit.
 */
export function handleUncaughtException(error: Error): void {
  if (isClientDisconnectAbort(error)) {
    log.warn('Client hung up mid-request (recovered, server kept alive)', {
      error: error.message,
      code: (error as NodeJS.ErrnoException).code,
    });
    return;
  }
  if (isRecoverableContentParseError(error)) {
    log.warn('Uncaught content-parse error (recovered, server kept alive)', {
      error: error.message,
      stack: error.stack,
    });
    return;
  }
  log.error('Uncaught exception, closing the databases and exiting', {
    error: error.message,
    stack: error.stack,
  });
  tearDownAndExit('uncaught exception');
}

/**
 * What an unhandled rejection does: keep running for transient network and
 * content-parse failures, otherwise close the databases and exit.
 */
export function handleUnhandledRejection(reason: unknown): void {
  // Transient network errors from outbound fetch() calls (LLM providers,
  // image APIs, etc.) can surface here if a stream body consumer doesn't
  // catch them. These are recoverable — log and continue rather than
  // taking the whole server down over a Cloudflare socket hiccup.
  if (isRecoverableNetworkRejection(reason)) {
    log.warn('Unhandled network rejection (recovered, server kept alive)', {
      reason: getErrorMessage(reason),
      code: (reason as NodeJS.ErrnoException | undefined)?.code,
      cause: reason instanceof Error && reason.cause
        ? (getErrorMessage(reason.cause))
        : undefined,
    });
    return;
  }

  // SyntaxError from JSON.parse on transient/malformed network content
  // (e.g. an LLM provider returning an empty or truncated streaming chunk)
  // is recoverable in the same way — the offending request fails, but the
  // server should keep running long enough for the next one to succeed.
  if (isRecoverableContentParseError(reason)) {
    const err = reason as SyntaxError;
    log.warn('Unhandled content-parse rejection (recovered, server kept alive)', {
      reason: err.message,
      stack: err.stack,
    });
    return;
  }

  log.error('Unhandled rejection, closing the databases and exiting', {
    reason: getErrorMessage(reason),
    stack: reason instanceof Error ? reason.stack : undefined,
  });
  tearDownAndExit('unhandled rejection');
}

/**
 * True for an uncaught exception the process should outlive: one a single
 * request or stream can cause. The one answer for the server and the job
 * child alike ({@link handleUncaughtException}, `child-entry.ts`).
 */
export function isRecoverableUncaughtException(error: unknown): boolean {
  return isClientDisconnectAbort(error) || isRecoverableContentParseError(error);
}

/**
 * True for an unhandled rejection the process should outlive: a transient
 * network failure or a truncated response body. The one answer for the server
 * and the job child alike ({@link handleUnhandledRejection}, `child-entry.ts`).
 */
export function isRecoverableUnhandledRejection(reason: unknown): boolean {
  return isRecoverableNetworkRejection(reason) || isRecoverableContentParseError(reason);
}

// ============================================================================
// Installation
// ============================================================================

/**
 * Install the stop-signal and fatal-error handlers, once per process. Called by
 * `server/main.ts` before anything starts, and by the SQLite backend when it connects
 * (so a process started some other way still closes its databases). Does
 * nothing in the forked job child.
 */
export function installProcessLifecycleHandlers(): void {
  if (isJobChild()) {
    log.debug('Not installing process lifecycle handlers in the job child; the parent stops it over IPC');
    return;
  }

  const state = getState();
  if (state.handlersInstalled) return;
  state.handlersInstalled = true;

  const onSignal = (signal: NodeJS.Signals) => {
    shutDownGracefully(signal).catch((error) => {
      // shutDownGracefully does not reject; this is the last guard before a
      // stop signal could leave the process running with nothing closed.
      log.error('Shutdown failed', { signal, error: getErrorMessage(error) });
      tearDownAndExit(`shutdown failed: ${signal}`);
    });
  };
  // Node opens these two at their first use, and once the terminal has gone
  // that open never returns: the first warning of a shutdown that a SIGHUP
  // began would hang the process, with the databases open and the lock held.
  void process.stdout;
  void process.stderr;
  process.on('SIGTERM', onSignal);
  process.on('SIGINT', onSignal);
  process.on(TERMINAL_CLOSED, onSignal);
  process.on('uncaughtException', handleUncaughtException);
  process.on('unhandledRejection', handleUnhandledRejection);

  log.debug('Process lifecycle handlers installed', { pid: process.pid });
}

// ============================================================================
// Recoverable-error classification
// ============================================================================

const RECOVERABLE_NETWORK_CODES = new Set([
  'UND_ERR_SOCKET',
  'UND_ERR_CLOSED',
  'UND_ERR_ABORTED',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_REQ_CONTENT_LENGTH_MISMATCH',
  'UND_ERR_RES_CONTENT_LENGTH_MISMATCH',
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'EPIPE',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EAI_AGAIN',
]);

function isRecoverableNetworkRejection(reason: unknown): boolean {
  if (!(reason instanceof Error)) return false;

  const code = (reason as NodeJS.ErrnoException).code;
  if (code && RECOVERABLE_NETWORK_CODES.has(code)) return true;

  const cause = (reason as Error & { cause?: unknown }).cause;
  if (cause instanceof Error) {
    const causeCode = (cause as NodeJS.ErrnoException).code;
    if (causeCode && RECOVERABLE_NETWORK_CODES.has(causeCode)) return true;
  }

  // Undici throws `TypeError: terminated` when a streaming fetch body is
  // cut off mid-flight. The error itself has no `code`, but its `cause`
  // is usually a SocketError with UND_ERR_SOCKET (handled above). Match
  // the bare message as a fallback for older undici versions.
  if (reason.name === 'TypeError' && reason.message === 'terminated') {
    return true;
  }

  return false;
}

/**
 * Node destroys an incoming request with `Error('aborted')`, code
 * `ECONNRESET`, when the browser goes away before the request finished — a
 * page reload, a closed tab, a navigation that cancels in-flight fetches.
 * When that error escapes the request's own promise chain (a body stream
 * nobody is reading any more, a socket handed off for an upgrade) it lands
 * here as an uncaughtException, and exiting over it took the whole server
 * down on an ordinary reload. It is the client's request that failed, never
 * the server's state, so it is always safe to keep running.
 */
export function isClientDisconnectAbort(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message === 'aborted' &&
    (error as NodeJS.ErrnoException).code === 'ECONNRESET'
  );
}

/**
 * `JSON.parse` on a truncated/empty network response throws a `SyntaxError`
 * that often surfaces here when an LLM provider hangs up mid-stream and the
 * SDK's stream iterator is processing chunks from a fire-and-forget context
 * (cleanup callbacks, abort handlers, log writers). These should fail the
 * specific request, not the whole server. Anchored on `JSON.parse` in the
 * stack so it stays narrow — a real source-level SyntaxError won't match.
 */
function isRecoverableContentParseError(reason: unknown): boolean {
  return (
    reason instanceof SyntaxError &&
    typeof reason.stack === 'string' &&
    reason.stack.includes('JSON.parse')
  );
}
