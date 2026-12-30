/**
 * Job-runner child entry point
 *
 * The parent forks this file via `child_process.fork`. The child:
 *   1. installs a logger transport that forwards records to the parent
 *   2. asserts the SQLCipher pepper is in env (inherited from the parent)
 *   3. warms the readonly DB connection and the repository proxy
 *   4. listens on `process.on('message', ...)` for `job`, `invalidate`,
 *      `memory-index-patch`, `plugins-changed` and `shutdown` messages
 *   5. for each job: runs the registered handler inside an
 *      AsyncLocalStorage scope that buffers repository write payloads,
 *      then posts a `job-result` message back with the buffered writes. A
 *      record of what has happened however the job ends (an LLM call, its
 *      usage) is posted as it is made instead (`always-write`)
 *
 * No DB writes happen in the child. The parent applies the batched
 * writes in a single `db.transaction(...)`.
 */

import { installChildLoggerTransport, logger } from '@/lib/logger';
// The turn manager's warnings go to the server's log, whatever is loaded first.
import '@/lib/chat/turn-manager/server-logger';
import { getErrorMessage } from '@/lib/error-utils';
import { getHandler } from '../handlers/child-handlers';
import { runWithJobScope, flushPendingWrites, takeJobResult, getChildRepositoriesProxy } from './child-repositories-proxy';
import {
  ParentToChildMessage,
  ChildAlwaysWriteMessage,
  ChildShutdownAckMessage,
  ChildWritePayload,
  isParentToChildMessage,
  describeIpcMessage,
} from '../ipc-types';
import { callHost, handleHostRpcResponse } from './host-rpc-client';
import { runWithJobClaim } from '../job-claim';
import { buildJobResultMessage } from './job-result-message';
import { reloadPluginsBehindGate, startPluginInitialization, whenPluginsReady } from './plugin-readiness';
import { initializeChildRuntime } from './child-startup';
import { installChildCrashContainment } from './crash-containment';
import { runAttributedToJob } from '../activity-registry';
import { activityKindForJobType } from '../activity-kinds';
import type { BackgroundJob } from '@/lib/schemas/types';
import { hasParentChannel, isJobChild } from '@/lib/process/runtime';
import { runOperation, startHeldLoopReports } from '@/lib/process/event-loop-delay';
import { provideParentCaller } from '@/lib/process/parent-call';
import { raiseConnectAttemptTimeout } from '@/lib/net/connect-attempt-timeout';
import { registerInstanceDiskRoots } from '@/lib/paths/disk-roots';
import { hasPendingWindowSkips } from '@/lib/llm/window-skips';
import { provideChildRepositories } from '@/lib/repositories/factory';

// Bootstrap: replace the singleton logger's transports so every record
// produced inside this process — including from `logger.child(...)` loggers
// already created at module top-levels — funnels through the parent.
installChildLoggerTransport();

const log = logger.child({ module: 'jobs:child:entry' });

if (!isJobChild()) {
  log.error('child-entry started without QUILLTAP_JOB_CHILD=1; refusing to run');
  process.exit(1);
}

if (!process.env.ENCRYPTION_MASTER_PEPPER) {
  log.error('child-entry started without ENCRYPTION_MASTER_PEPPER; refusing to run');
  process.exit(1);
}

if (!hasParentChannel()) {
  log.error('child-entry started without an IPC channel; refusing to run');
  process.exit(1);
}

// At debug only: a held loop here holds a job, and not the server.
startHeldLoopReports({ warnMs: Infinity });

// Jobs call providers from here, and the setting is per process.
raiseConnectAttemptTimeout();

// A job's failure text is stored and shown; this process has its own copy of the rule's folders.
registerInstanceDiskRoots();

// The child's repository container is the proxy (writes buffered for the
// parent, reads through the read-only connection). Registered here, not
// required by the locator, so the proxy stays out of the server's module
// graph. Then warm it so the first job dispatch doesn't pay the
// construction cost on a hot path.
provideChildRepositories(getChildRepositoriesProxy);
getChildRepositoriesProxy();

// Domain code that must change something in the parent at once asks through this.
provideParentCaller((method, ...args) => callHost(method as Parameters<typeof callHost>[0], ...args));

// Initialize the plugin/provider registry in the child. Handlers like
// EMBEDDING_GENERATE call into `providerRegistry.createEmbeddingProvider`,
// and `initializePlugins` is the canonical wiring path. It's read-only
// (scans plugins, loads modules, registers in memory) so it's safe to
// run inside the child's readonly DB context. It runs asynchronously so
// the child answers IPC at once, but every job waits for it to settle
// (`whenPluginsReady` in `runJob`): the parent forks the child on the first
// job and sends it straight away, and a handler that reached the registry
// first used to fail with "Provider '…' not found in registry" (bug 243).
//
// The database backend is connected first, in the same gate: connecting it is
// what opens the mount-index and LLM-logs databases, whose repositories never
// open them on their own (see child-startup.ts).
startPluginInitialization(() =>
  initializeChildRuntime({
    initDatabase: async () => {
      const { initializeDatabase } = await import('@/lib/database/manager');
      return initializeDatabase();
    },
    initPlugins: async () => {
      const { initializePlugins } = await import('@/lib/startup/plugin-initialization');
      const result = await initializePlugins();
      if (result.kind === 'loaded') {
        log.info('Plugin registry initialized in child', {
          total: result.stats.total,
          enabled: result.stats.enabled,
          errors: result.stats.errors,
        });
      } else {
        log.warn('Plugin registry did not load plugins in child', {
          kind: result.kind,
          errors: result.errors,
        });
      }
    },
  }),
);

log.info('Job-runner child ready', {
  pid: process.pid,
  node: process.versions.node,
  electron: process.versions.electron ?? null,
});

// ============================================================================
// In-flight tracking
// ============================================================================

interface ChildState {
  inFlight: number;
  shuttingDown: boolean;
  shutdownAckSent: boolean;
}

const state: ChildState = {
  inFlight: 0,
  shuttingDown: false,
  shutdownAckSent: false,
};

// ============================================================================
// Message routing
// ============================================================================

process.on('message', (raw: unknown) => {
  if (!isParentToChildMessage(raw)) {
    log.warn('Ignoring malformed parent message', describeIpcMessage(raw));
    return;
  }
  const msg = raw as ParentToChildMessage;
  switch (msg.type) {
    case 'job':
      runJob(msg.job).catch(err => {
        log.error('Unexpected error escaping runJob', { error: getErrorMessage(err) });
      });
      break;
    case 'invalidate':
      handleInvalidate(msg.target, msg.key).catch(err => {
        log.warn('Cache invalidation failed', {
          target: msg.target,
          key: msg.key,
          error: getErrorMessage(err),
        });
      });
      break;
    case 'memory-index-patch':
      handleMemoryIndexPatch(msg.characterId, msg.entries).catch(err => {
        log.warn('Memory index patch failed', {
          characterId: msg.characterId,
          error: getErrorMessage(err),
        });
      });
      break;
    case 'plugins-changed':
      void reloadPluginsBehindGate(reloadChildPlugins);
      break;
    case 'shutdown':
      beginShutdown();
      break;
    case 'host-rpc-response':
      handleHostRpcResponse(msg);
      break;
  }
});

process.on('disconnect', () => {
  // Parent went away — exit cleanly. Don't try to send anything.
  log.warn('IPC channel disconnected; child exiting');
  process.exit(0);
});

// A stop signal often goes to the whole process group, this child included:
// SIGINT from Ctrl-C in a terminal, SIGHUP from closing its window, SIGTERM
// from a service manager. Dying on one would drop the jobs in flight before
// the parent could ask for them: the parent's shutdown drain sends `shutdown`,
// waits for the results and applies their writes before it closes the
// databases. So the child leaves all three to the parent. It still stops on
// SIGKILL (the parent's kill once the drain runs out of time) and when the IPC
// channel closes, which is what ends it if the parent dies.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(signal, () => {
    log.debug(`Ignoring ${signal}: the parent process orchestrates shutdown`, { inFlight: state.inFlight });
  });
}

// ============================================================================
// Job execution
// ============================================================================

async function runJob(job: BackgroundJob): Promise<void> {
  if (state.shuttingDown) {
    // Parent should not be sending jobs after a shutdown was requested,
    // but if it does, surface a failure rather than silently dropping.
    sendJobResult(job, false, [], 'Child is shutting down');
    return;
  }

  state.inFlight++;
  log.info('Running job in child', { jobId: job.id, type: job.type, attempts: job.attempts });

  try {
    await whenPluginsReady();
    await runWithJobClaim({ jobId: job.id, attempts: job.attempts }, () => runWithJobScope(job.id, async () => {
      const handler = getHandler(job.type);
      // Attribute the handler to its own chip kind without adding a count —
      // the job row already is the count. Inline work of the *same* kind
      // inside the handler collapses into it; inline work of another kind
      // (a Concierge classification during scene tracking, say) still counts
      // and mirrors up to the parent.
      await runAttributedToJob(activityKindForJobType(job.type), () =>
        runOperation(job.type, () => handler(job)));
      // Cheap-LLM tasks this process could not send for size are told to
      // their chats once (#772); the notice's write rides this job's flush.
      // Loaded only when there is something to say.
      if (hasPendingWindowSkips()) {
        const { postWindowSkipNotices } = await import('@/lib/services/prospero-notifications/writer');
        await postWindowSkipNotices();
      }
      const writes = flushPendingWrites();
      sendJobResult(job, true, writes, undefined, undefined, takeJobResult());
    }, job.type, (write) => sendAtOnce(job, write)));
  } catch (err) {
    const errorMessage = getErrorMessage(err);
    const stack = err instanceof Error ? err.stack : undefined;
    log.warn('Job handler threw', { jobId: job.id, type: job.type, error: errorMessage });
    sendJobResult(job, false, [], errorMessage, stack);
  } finally {
    state.inFlight--;
    if (state.shuttingDown && state.inFlight === 0 && !state.shutdownAckSent) {
      finalizeShutdown();
    }
  }
}

/** Send the parent a write of `job` that does not wait for its result. */
function sendAtOnce(job: BackgroundJob, write: ChildWritePayload): void {
  const msg: ChildAlwaysWriteMessage = { type: 'always-write', jobId: job.id, write };
  if (!trySend(msg)) {
    log.error('A record could not be sent to the parent and is lost', { jobId: job.id, type: job.type, method: write.method });
  }
}

/**
 * Send `job`'s result to the parent. The message echoes the attempt the job
 * was dispatched with, so the parent can tell a stale attempt's result from
 * the live one's (#412).
 */
function sendJobResult(
  job: BackgroundJob,
  ok: boolean,
  writes: ReturnType<typeof flushPendingWrites>,
  errorMessage?: string,
  stack?: string,
  result?: unknown,
): void {
  const msg = buildJobResultMessage(job, {
    ok,
    writes,
    result,
    ...(errorMessage ? { error: { message: errorMessage, stack } } : {}),
  });
  log.debug('Sending job result', { jobId: job.id, attempts: job.attempts, ok, writes: writes.length });
  trySend(msg);
}

// ============================================================================
// Cache invalidation
// ============================================================================

async function handleInvalidate(target: 'vectorStore' | 'mountPoint', key: string): Promise<void> {
  // Lazy import so the parent doesn't pay the cost.
  if (target === 'vectorStore') {
    const { memoryIndex } = await import('@/lib/memory/index-store');
    memoryIndex.reload(key);
  } else if (target === 'mountPoint') {
    // The parent's `invalidateMountPoint` / `invalidateAll`, forwarded by its
    // dispatcher. Nothing is registered to listen here, so the drop stops in
    // this process.
    const mod = await import('@/lib/mount-index/mount-chunk-cache');
    if (key === mod.ALL_MOUNT_POINTS) {
      mod.invalidateAll();
    } else {
      mod.invalidateMountPoint(key);
    }
    log.debug('Dropped cached mount chunks on the parent\'s word', { mountPointId: key });
  }
}

async function handleMemoryIndexPatch(
  characterId: string,
  entries: Array<{ id: string; embedding: Float32Array; tier: 'hot' | 'cold' }>,
): Promise<void> {
  // Cache only: the rows are already written. A character whose cache is not
  // loaded costs nothing (the next search reads the rows).
  const { memoryIndex } = await import('@/lib/memory/index-store');
  await memoryIndex.takeParentPatch(characterId, entries);
  log.debug('Patched memory index cache from parent admission', { characterId, entries: entries.length });
}

// ============================================================================
// Plugin reload
// ============================================================================

/**
 * The parent's plugins changed (a plugin switched on or off, installed or
 * removed): rebuild this process's registries with `reloadPlugins()`, which
 * reads the saved on/off choices afresh. Runs behind the readiness gate, so
 * jobs arriving meanwhile wait for it.
 */
async function reloadChildPlugins(): Promise<void> {
  log.debug('Parent reports the plugins changed; reloading the plugin registry');
  try {
    const { reloadPlugins } = await import('@/lib/plugins/loader');
    const result = await reloadPlugins();
    if (result.kind === 'loaded') {
      log.info('Plugin registry reloaded in child', {
        total: result.stats.total,
        enabled: result.stats.enabled,
        errors: result.stats.errors,
      });
    } else {
      log.warn('Plugin registry reload did not load plugins in child', {
        kind: result.kind,
        errors: result.errors,
      });
    }
  } catch (err) {
    log.error('Plugin registry reload failed in child', { error: getErrorMessage(err) });
  }
}

// ============================================================================
// Shutdown
// ============================================================================

function beginShutdown(): void {
  if (state.shuttingDown) return;
  state.shuttingDown = true;
  log.info('Shutdown requested; draining in-flight jobs', { inFlight: state.inFlight });
  if (state.inFlight === 0) {
    finalizeShutdown();
  } else {
    // Safety: cap the drain at 30 seconds — parent already kills us at 5 s,
    // but if we get a clean disconnect signal the drain timer covers us.
    setTimeout(() => {
      if (!state.shutdownAckSent) {
        log.warn('Shutdown drain timeout; forcing exit', { inFlight: state.inFlight });
        finalizeShutdown();
      }
    }, 30_000).unref();
  }
}

function finalizeShutdown(): void {
  state.shutdownAckSent = true;
  const ack: ChildShutdownAckMessage = { type: 'shutdown-ack' };
  trySend(ack);
  // Give the IPC channel one tick to flush, then exit.
  setTimeout(() => process.exit(0), 50).unref();
}

// ============================================================================
// Crash containment
// ============================================================================

// Transient stream failures are logged and outlived, as in the server; any
// other uncaught error exits non-zero so the parent restarts the child.
installChildCrashContainment();

// ============================================================================
// Helpers
// ============================================================================

/** False when the message could not be posted. */
function trySend(msg: unknown): boolean {
  if (!hasParentChannel()) return false;
  try {
    process.send!(msg);
    return true;
  } catch (err) {
    log.warn('Failed to post IPC message', {
      type: (msg as { type?: unknown })?.type,
      error: getErrorMessage(err),
    });
    return false;
  }
}
