/**
 * Database Unlock API v1
 *
 * GET /api/v1/system/unlock - Returns database key state, hasUserPassphrase, autoLockMinutes
 * POST /api/v1/system/unlock?action=setup - First-run setup
 * POST /api/v1/system/unlock?action=unlock - Unlock with passphrase
 * POST /api/v1/system/unlock?action=store - Store env var pepper in .dbkey file
 * POST /api/v1/system/unlock?action=change-passphrase - Change the .dbkey passphrase
 * POST /api/v1/system/unlock?action=lock - Lock the application (auto-lock)
 *
 * This endpoint is unauthenticated because it must be accessible before
 * the app is fully operational (during locked mode and initial setup).
 *
 * Replaces the pepper-vault endpoint with .dbkey file-based key management.
 */

import { createKeyedLock } from '@/lib/utils/keyed-lock';
import { logger } from '@/lib/logger';
import { startupFailureText } from '@/lib/startup/failure-text';
import { badRequest, errorResponse, serverError, successResponse, unauthorized, type ApiResponse } from '@/lib/api/responses';
import {
  unlockRetryAfterSeconds,
  recordUnlockFailure,
  recordUnlockSuccess,
} from '@/lib/startup/unlock-throttle';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { API } from '@/lib/api/contract';
import type { UnlockStateResponse } from '@/lib/api/contract/responses/system';
import { createContextFreeHandler } from '@/lib/api/middleware';
import { readInstanceSettingsForEdit } from '@/lib/instance-settings';
import { resumeDeferredWork, suspendDeferredWork } from '@/lib/process/deferred-work';
import { allowRunsAfterUnlock, holdRunsForLock, runStoppable, stopRunsForLock } from '@/lib/process/stoppable-runs';
import { holdRealtime, releaseRealtime } from '@/lib/realtime/bus';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';
import { yieldToEventLoop } from '@/lib/utils/sleep';

const unlockLogger = logger.child({ module: 'api-unlock' });

/**
 * Every action that changes the key runs alone, in the order it was asked for,
 * whichever copy of this route took it. A lock that began while an unlock was
 * reopening the databases would have its holds let go by that unlock, and one
 * that an unlock overtook would clear the key behind it.
 */
const keyActions = createKeyedLock('system.unlock.key-actions');
const inTurn = <T>(run: () => Promise<T>): Promise<T> => keyActions('key', run);

type UnlockAction = 'setup' | 'unlock' | 'store' | 'change-passphrase' | 'lock';

/**
 * GET /api/v1/system/unlock
 *
 * Returns the current database key state.
 */
export const GET = createContextFreeHandler(async () => {
  try {
    const { startupState } = await import('@/lib/startup/startup-state');
    const { getDbKeyState, getHasUserPassphrase } = await import('@/lib/startup/dbkey');

    // startupState is the authoritative source (set during start-up)
    const state = startupState.getPepperState?.() ?? getDbKeyState();
    const hasUserPassphrase = getHasUserPassphrase();

    // Only fetch autoLockMinutes when the app is unlocked and operational
    let autoLockMinutes: number | null = null;
    if (state === 'resolved') {
      try {
        // As the card shows them (the defaults before anything is saved)
        const chatSettings = await readInstanceSettingsForEdit();
        if (chatSettings?.autoLockSettings?.enabled) {
          autoLockMinutes = chatSettings.autoLockSettings.idleMinutes;
        }
      } catch (settingsError) {
        unlockLogger.warn('Could not fetch auto-lock settings', {
          error: getErrorMessage(settingsError),
        });
      }
    }

    return successResponse<UnlockStateResponse>({ state, hasUserPassphrase, autoLockMinutes });
  } catch (error) {
    unlockLogger.error('Error getting database key status', {
      error: getErrorMessage(error),
    });
    return serverError('Failed to get database key status');
  }
});

/**
 * POST /api/v1/system/unlock?action=setup|unlock|store
 *
 * Dispatches database key actions.
 */
export const POST = createContextFreeHandler(async (request: Request) => {
  return dispatchAction(request, API['/api/v1/system/unlock'].POST, {
    setup: () => runUnlockAction(request, 'setup', (body) => inTurn(() => handleSetup(getPassphrase(body)))),
    unlock: () => runUnlockAction(request, 'unlock', (body) => inTurn(() => throttled('unlock', () => handleUnlock(getPassphrase(body))))),
    store: () => runUnlockAction(request, 'store', (body) => inTurn(() => handleStore(getPassphrase(body)))),
    'change-passphrase': () => runUnlockAction(request, 'change-passphrase', (body) => inTurn(() => throttled('change-passphrase', () => handleChangePassphrase(body)))),
    lock: () => runUnlockAction(request, 'lock', (body) => handleLock({ auto: body.auto === true })),
  });
});

/**
 * Parse the JSON body, run one key action against it, and turn a thrown error
 * into a logged 500 — the shared shell every action above runs inside.
 */
async function runUnlockAction(
  request: Request,
  action: UnlockAction,
  run: (body: Record<string, unknown>) => Promise<ApiResponse>
): Promise<ApiResponse> {
  const body = await parseRequestBody(request);
  if (body instanceof Response) {
    return body;
  }

  try {
    return await run(body);
  } catch (error) {
    unlockLogger.error('Error in database key action', {
      action,
      error: getErrorMessage(error),
    });
    return serverError(publicErrorMessage(error, 'Internal server error'));
  }
}

async function parseRequestBody(request: Request): Promise<Record<string, unknown> | ApiResponse> {
  try {
    const body = await request.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return badRequest('Request body must be a JSON object');
    }
    return body as Record<string, unknown>;
  } catch {
    return badRequest('Invalid JSON body');
  }
}

function getPassphrase(body: Record<string, unknown>): string {
  return typeof body.passphrase === 'string' ? body.passphrase : '';
}

/**
 * Handle first-run setup: generate pepper, encrypt, write .dbkey.
 *
 * After setup, any existing plaintext databases are encrypted immediately
 * so there is no window where data sits unencrypted on disk.
 *
 * The conversion swaps the database files on disk, so every live handle must
 * be closed first and reopened afterwards — and that teardown goes through
 * `suspendDatabase()` / `resumeDatabase()`, never through the raw client
 * closers. Closing the client behind the backend's back left the backend
 * caching a shut handle and every repository call throwing
 * "The database connection is not open" until the process restarted (bug 64).
 */
async function handleSetup(passphrase: string): Promise<ApiResponse> {
  unlockLogger.info('Database key setup requested');

  const { setupDbKey } = await import('@/lib/startup/dbkey');
  const { startupState } = await import('@/lib/startup/startup-state');

  const result = setupDbKey(passphrase);
  startupState.setPepperState('resolved');

  unlockLogger.info('Database key setup complete');

  // Encrypt any existing plaintext databases now — on fresh installs the
  // database is created during migrations (`run-migrations`) before the user runs
  // setup, so it starts life as plaintext.  Without this, the DB would
  // only get encrypted on the next restart (`encrypt-databases`).
  const pepper = process.env.ENCRYPTION_MASTER_PEPPER;
  let suspended = false;

  try {
    const fs = await import('fs');
    const { getSQLiteDatabasePath, getLLMLogsDatabasePath, getMountIndexDatabasePath } = await import('@/lib/paths');
    const { getDatabaseEncryptionState } = await import('@/lib/startup/db-encryption-state');
    const { convertDatabaseToEncrypted } = await import('@/lib/startup/db-encryption-converter');
    const { suspendDatabase } = await import('@/lib/database/manager');

    if (pepper) {
      // Close any open migration connections before conversion
      try {
        const { closeSQLite } = await import('../../../../../migrations/lib/database-utils');
        closeSQLite();
      } catch { /* ignore */ }

      // Close the app's own handles — main, LLM logs and mount index — through
      // the manager, so the backend and the manager cache both learn that the
      // connection is gone rather than only the client singleton.
      const suspension = await suspendDatabase();
      suspended = suspension.suspended;

      // A handle that failed to close may still be open on its file, and the
      // conversion replaces the file: a write through that handle would land
      // in the old one and be lost. Leave every file as it is; `encrypt-databases`
      // converts them at the next start, before anything opens them.
      const dbPaths = suspension.closeFailures.length > 0
        ? []
        : [getSQLiteDatabasePath(), getLLMLogsDatabasePath(), getMountIndexDatabasePath()];
      if (suspension.closeFailures.length > 0) {
        unlockLogger.warn('Skipping post-setup encryption: a database did not close cleanly (will convert on next restart)', {
          closeFailures: suspension.closeFailures,
        });
      }

      // All three databases, mirroring `encrypt-databases`'s list. Leaving the mount
      // index out meant document-store bytes sat in plaintext on disk until
      // the next restart.
      for (const dbPath of dbPaths) {
        if (!fs.default.existsSync(dbPath)) continue;
        const state = getDatabaseEncryptionState(dbPath);
        if (state === 'unknown') {
          unlockLogger.warn('Skipping post-setup encryption — header read failed; will retry on next restart', { dbPath });
          continue;
        }
        if (state === 'plaintext') {
          unlockLogger.info('Encrypting existing plaintext database after setup', { dbPath });
          convertDatabaseToEncrypted(dbPath, pepper);
        }
      }
    }
  } catch (encErr) {
    // Non-fatal — `encrypt-databases` will retry on next restart
    unlockLogger.warn('Post-setup database encryption failed (will retry on next restart)', {
      error: getErrorMessage(encErr),
    });
  }

  // Reopen against the (now encrypted) files before reporting success, so the
  // response means "the app is usable", not merely "the key was written".
  // The pepper is already in process.env, so the reconnect keys correctly.
  let requiresRestart = false;

  if (suspended) {
    try {
      const { resumeDatabase } = await import('@/lib/database/manager');
      await resumeDatabase();
      unlockLogger.info('Database reopened after post-setup encryption');
    } catch (resumeErr) {
      // Never fail the response over this: the pepper below is the user's one
      // and only chance to write the key down, and a restart repairs the
      // connection anyway (`provision-db-key` reopens with the key from .dbkey).
      requiresRestart = true;
      unlockLogger.error('Failed to reopen database after setup — a restart is required', {
        error: getErrorMessage(resumeErr),
      });
    }
  }

  // Jobs enqueued before setup (the seed stores' embeddings, among others)
  // have been waiting for the pepper; the processor host defers forking the
  // job child until it exists. Now it does, so start working the queue.
  if (!requiresRestart) {
    try {
      const { ensureProcessorRunning } = await import('@/lib/background-jobs');
      ensureProcessorRunning();
      unlockLogger.debug('Background job processor woken after setup');
    } catch (wakeErr) {
      unlockLogger.warn('Could not wake the background job processor after setup', {
        error: getErrorMessage(wakeErr),
      });
    }
  }

  // Return the pepper once for the user to save
  return successResponse({
    pepper: result.pepper,
    requiresRestart,
    message: 'Encryption key generated and stored. Save this value — it will not be displayed again.',
  });
}

/**
 * Apply the attempt throttle around an action that checks a passphrase
 * ({@link handleUnlock}, {@link handleChangePassphrase}; they share one
 * counter): refuse with 429 and Retry-After while a lockout window is open,
 * count a 401 as a failure, and clear the counter on success. Called inside one
 * turn of the key actions, so attempts are counted one at a time.
 */
async function throttled(action: UnlockAction, attempt: () => Promise<ApiResponse>): Promise<ApiResponse> {
  const retryAfter = unlockRetryAfterSeconds();
  if (retryAfter > 0) {
    unlockLogger.warn('Passphrase attempt refused: too many failed attempts', { action, retryAfterSeconds: retryAfter });
    const response = errorResponse('Too many failed passphrase attempts. Try again later.', 429, {
      details: { retryAfterSeconds: retryAfter },
    });
    response.headers.set('Retry-After', String(retryAfter));
    return response;
  }

  const response = await attempt();
  if (response.status === 401) {
    recordUnlockFailure();
    unlockLogger.debug('Passphrase failure recorded for throttling', { action });
  } else if (response.ok) {
    recordUnlockSuccess();
  }
  return response;
}

/**
 * Handle unlock: decrypt .dbkey file with passphrase, then either reopen what
 * a lock closed (an auto-lock: the databases and the job processor, and
 * nothing else — start-up has already run) or resume a start-up that stopped
 * at the passphrase prompt.
 *
 * Supports two scenarios:
 * 1. Normal: .dbkey file exists with passphrase — use unlockDbKey()
 * 2. Legacy migration: no .dbkey file but pepper_vault has passphrase — use
 *    legacy unlockPepper(), then migrate to .dbkey format
 */
async function handleUnlock(passphrase: string): Promise<ApiResponse> {
  unlockLogger.info('Database key unlock requested');

  if (!passphrase) {
    return badRequest('Passphrase is required to unlock');
  }

  const { unlockDbKey, getDbKeyState, storeEnvPepperInDbKey, overrideDbKeyState, lockDbKey } = await import('@/lib/startup/dbkey');
  const { startupState } = await import('@/lib/startup/startup-state');

  let success: boolean;
  const dbKeyState = getDbKeyState();

  // Another tab got here first (after an auto-lock, every open tab shows the
  // unlock page). The passphrase is not tested, so this is neither a success
  // nor a wrong attempt: a 409 leaves the count in `throttled` as it was.
  if (dbKeyState === 'resolved' || dbKeyState === 'needs-vault-storage') {
    unlockLogger.info('Unlock not needed: the key is already in hand', { dbKeyState });
    return errorResponse('Quilltap is already unlocked.', 409, { code: 'ALREADY_UNLOCKED' });
  }

  // Legacy migration: startupState says needs-passphrase but dbkey module
  // is in needs-setup (no .dbkey file). This means the pepper is in the old
  // pepper_vault SQLite table and must be unlocked via the legacy system.
  if (dbKeyState === 'needs-setup' && startupState.getPepperState?.() === 'needs-passphrase') {
    unlockLogger.info('Legacy pepper vault detected — unlocking via pepper-vault migration path');

    const { unlockPepper } = await import('@/lib/startup/pepper-vault');
    success = unlockPepper(passphrase);

    if (success) {
      // Pepper is now in process.env — migrate to .dbkey file format
      unlockLogger.info('Legacy pepper unlocked, migrating to .dbkey file');
      try {
        // Set dbkey state to allow storage, then write the .dbkey file
        overrideDbKeyState('needs-vault-storage');
        storeEnvPepperInDbKey(passphrase);
        unlockLogger.info('Legacy pepper migrated to .dbkey file successfully');
      } catch (migrationError) {
        // Migration to .dbkey failed, but pepper is unlocked — continue anyway
        unlockLogger.warn('Failed to migrate legacy pepper to .dbkey file, continuing with unlocked pepper', {
          error: getErrorMessage(migrationError),
        });
        overrideDbKeyState('resolved');
      }
    }
  } else {
    success = unlockDbKey(passphrase);
  }

  if (!success) {
    unlockLogger.warn('Database key unlock failed: wrong passphrase');
    return unauthorized('Incorrect passphrase');
  }

  // Reopen the handles that `handleLock` suspended. Returns null when nothing
  // was cached — that is the boot-locked case (`needs-passphrase` at startup),
  // where the database was never opened and the deferred start-up below
  // owns initialization; forcing a connect here would race it.
  // A backend to resume also tells the two kinds of lock apart: this process
  // had already opened its databases, so start-up ran here and the lock was
  // an auto-lock (or the Lock button), not a start that is still waiting.
  let resumedSuspendedDatabase = false;
  try {
    const { resumeDatabase } = await import('@/lib/database/manager');
    const resumed = await resumeDatabase();
    if (resumed) {
      resumedSuspendedDatabase = true;
      unlockLogger.info('Database reopened after unlock');
    } else {
      unlockLogger.debug('No suspended database to reopen: this start stopped at the passphrase prompt');
    }
  } catch (resumeErr) {
    unlockLogger.error('Failed to reopen the database after unlock', {
      error: getErrorMessage(resumeErr),
    });
    // Stay locked rather than half-unlocked: with the key cleared again, every
    // reader of the lock state agrees, and a second attempt can retry the reopen.
    lockDbKey();
    return serverError('The passphrase was accepted, but the database could not be reopened. Try again, or restart Quilltap.');
  }

  startupState.setPepperState('resolved');
  releaseRealtime();
  allowRunsAfterUnlock();

  // `handleLock` held the job processor stopped; the databases are open
  // again, so let it work the queue. A no-op at a start that began locked,
  // where it was never suspended and the deferred start-up below starts it.
  try {
    const { resumeProcessor } = await import('@/lib/background-jobs');
    resumeProcessor('lock');
  } catch (wakeErr) {
    unlockLogger.warn('Could not resume the background job processor after unlock', {
      error: getErrorMessage(wakeErr),
    });
  }

  resumeDeferredWork();

  // Terminals may be opened again; the ones the lock ended stay ended.
  try {
    const { ptyManager } = await import('@/lib/terminal/pty-manager');
    ptyManager.resume();
  } catch (wakeErr) {
    unlockLogger.warn('Could not let terminals open again after unlock', {
      error: getErrorMessage(wakeErr),
    });
  }

  // Likewise the interval schedulers `performLock` held. A no-op when none
  // were held.
  try {
    const { resumeIntervalSchedulers } = await import('@/lib/background-jobs');
    resumeIntervalSchedulers('lock');
  } catch (wakeErr) {
    unlockLogger.warn('Could not resume the interval schedulers after unlock', {
      error: getErrorMessage(wakeErr),
    });
  }

  if (startupState.getPhase() === 'locked' && resumedSuspendedDatabase) {
    // Unlocked after an auto-lock. Start-up has already run in this process:
    // plugins, migrations, seeding, the schedulers and the watchers are all
    // still in place, and start-up has no "already started" guard, so
    // running it again would do every one of them a second time (#422). Put
    // the phase back to what the lock replaced and leave start-up alone.
    if (startupState.isReady()) {
      startupState.setPhase('complete');
      unlockLogger.info('Server unlocked after an auto-lock; start-up had completed and is not run again');
    } else if (startupState.getStats().error) {
      startupState.setPhase('failed');
      unlockLogger.warn('Server unlocked after a lock that fell on a failed start-up; start-up is not run again', {
        startupError: startupState.getStats().error,
      });
    } else {
      // Locked while start-up was still under way: it sets its own phases as
      // it goes on, and marks itself complete.
      unlockLogger.warn('Server unlocked after a lock that fell during start-up; leaving the phase to the start-up still running');
    }
  } else if (startupState.getPhase() === 'locked') {
    // A start that stopped at the passphrase prompt: nothing has been
    // initialized yet, so run the rest of start-up now.
    unlockLogger.info('Server unlocked — triggering deferred startup initialization');
    const { startupProgress } = await import('@/lib/startup/progress');
    startupProgress.setCurrent('subsystem:unlocking');

    // Run start-up again, asynchronously: the boot run halted at the
    // passphrase. This route runs in the same copy of `lib/` as the boot run
    // (`server/main.ts`); start-up's state (startupState, startupProgress, the
    // plugin registries) is process-wide besides. A run that must finish: a
    // lock now would close the databases under the migrations. It is registered
    // here, before this answer lets a lock in.
    void runStoppable('start-up', async () => {
      await yieldToEventLoop();
      try {
        const { runServerStartup } = await import('@/lib/startup/run-phases');
        unlockLogger.debug('Running start-up after the unlock');
        await runServerStartup();
      } catch (err) {
        unlockLogger.error('Deferred startup initialization failed', {
          error: getErrorMessage(err),
        });
        startupState.setPhase('failed');
        const told = startupFailureText(err, 'after the unlock');
        startupState.setError(told);
        startupProgress.publish({
          rawLabel: 'subsystem:errored',
          level: 'error',
          detail: told,
        });
      }
    }, { mustFinish: 'Quilltap is still starting up' });
  }

  unlockLogger.info('Database key unlocked successfully');
  return successResponse({});
}

/**
 * Handle store: encrypt existing env var pepper into .dbkey file
 */
async function handleStore(passphrase: string): Promise<ApiResponse> {
  unlockLogger.info('Database key store requested');

  const { storeEnvPepperInDbKey } = await import('@/lib/startup/dbkey');
  const { startupState } = await import('@/lib/startup/startup-state');

  storeEnvPepperInDbKey(passphrase);
  startupState.setPepperState('resolved');

  unlockLogger.info('Pepper stored in .dbkey file successfully');
  return successResponse({});
}

/**
 * Handle change-passphrase: re-wrap the pepper in a new .dbkey with a different passphrase.
 *
 * Requires the app to be in 'resolved' state (unlocked).
 * Accepts { oldPassphrase, newPassphrase } — either can be empty string
 * (empty = no passphrase / internal sentinel).
 *
 * After the `.dbkey` re-wrap succeeds, every ARCHIVE bundle is re-encrypted
 * from the old passphrase to the new one (§4.2c of the character-archive
 * spec) — archives are encrypted under the passphrase, not the pepper, and
 * would otherwise silently still want the old one. A partial failure there
 * does NOT fail the passphrase change (which has already happened); the
 * response's `archives` summary names the bundles left behind so the UI can
 * report them.
 */
async function handleChangePassphrase(body: Record<string, unknown>): Promise<ApiResponse> {
  unlockLogger.info('Passphrase change requested');

  const { getDbKeyState, changePassphrase, INTERNAL_PASSPHRASE } = await import('@/lib/startup/dbkey');
  const state = getDbKeyState();

  if (state !== 'resolved') {
    unlockLogger.warn('Cannot change passphrase: app not unlocked', { state });
    return badRequest('Application must be unlocked before changing the passphrase');
  }

  const oldPassphrase = typeof body.oldPassphrase === 'string' ? body.oldPassphrase : '';
  const newPassphrase = typeof body.newPassphrase === 'string' ? body.newPassphrase : '';

  const result = changePassphrase(oldPassphrase, newPassphrase);

  if (!result.success) {
    unlockLogger.warn('Passphrase change failed', { error: result.error });
    return unauthorized(result.error || 'Passphrase change failed');
  }

  // Phase two: rewrite the archive library under the new passphrase, using
  // the same empty-string → internal-sentinel rule changePassphrase applied.
  let archives;
  try {
    const { reencryptArchiveBundles } = await import('@/lib/characters/archive-reencrypt');
    archives = await reencryptArchiveBundles(
      oldPassphrase.length > 0 ? oldPassphrase : INTERNAL_PASSPHRASE,
      newPassphrase.length > 0 ? newPassphrase : INTERNAL_PASSPHRASE
    );
  } catch (error) {
    // The passphrase change itself already succeeded; report the archive
    // sweep as wholly failed rather than pretending it ran.
    unlockLogger.error('Archive re-encryption pass failed', {
      error: getErrorMessage(error),
    });
    archives = {
      total: -1,
      reencrypted: 0,
      failures: [
        {
          fileId: '',
          filename: '(all archives)',
          reason: publicErrorMessage(error),
        },
      ],
    };
  }

  unlockLogger.info('Passphrase changed successfully', {
    archivesTotal: archives.total,
    archivesReencrypted: archives.reencrypted,
    archivesFailed: archives.failures.length,
  });
  return successResponse({ success: true, archives });
}

/**
 * A run that must finish (a restore, an import) holds a lock off. Asked for by
 * hand, the lock is refused with a sentence that says what is running. The idle
 * timer (`auto`) has nobody to tell: it waits, outside the turn so nothing
 * queues behind it, and locks the moment the run ends.
 */
async function handleLock({ auto }: { auto: boolean }): Promise<ApiResponse> {
  for (;;) {
    const outcome = await inTurn(performLock);
    if (outcome instanceof Response) return outcome;
    if (!auto) {
      unlockLogger.info('Lock refused: something must finish first', { reason: outcome.reason });
      return errorResponse(
        `Quilltap cannot lock yet because ${outcome.reason}. Try again when it has finished.`,
        409,
        { code: 'LOCK_MUST_WAIT' },
      );
    }
    unlockLogger.info('Auto-lock waiting for something that must finish', { reason: outcome.reason });
    await outcome.released;
  }
}

/** What a lock that could not begin is waiting for. */
type LockHeldOff = { reason: string; released: Promise<void> };

/**
 * Lock: stop what is running, close the databases and clear the pepper from
 * memory. Asked for by the auto-lock idle timer, or by an API caller.
 *
 * The instance lock (`data/quilltap.lock`) is NOT given up: the process is
 * still running, and `suspendDatabase()` keeps the lock and its heartbeat so
 * no other Quilltap can claim the data directory while this one is locked.
 */
async function performLock(): Promise<ApiResponse | LockHeldOff> {
  unlockLogger.info('Lock requested');

  const { getDbKeyState, lockDbKey, getHasUserPassphrase } = await import('@/lib/startup/dbkey');
  const state = getDbKeyState();

  if (state !== 'resolved') {
    unlockLogger.warn('Cannot lock: app not in resolved state', { state });
    return badRequest('Application is not currently unlocked');
  }

  if (!getHasUserPassphrase()) {
    unlockLogger.warn('Cannot lock: no user passphrase set');
    return badRequest('Cannot lock without a user passphrase');
  }

  const hold = holdRunsForLock();
  if (!hold.ok) return { reason: hold.reason, released: hold.released };

  // Requests let in before the lock go first, with the terminals: a reply still
  // streaming, a tool loop, a wizard, an export. Each is stopped and puts away
  // what it had while the databases are open, and none begins until
  // `allowRunsAfterUnlock` in `handleUnlock`.
  const runsStopped = stopRunsForLock();

  // A shell holds whatever its user typed and printed,
  // and a socket opened before the lock is never asked again whether the
  // instance is locked, so one left running would go on taking commands.
  // `suspend` waits for each exit to be written, which needs the databases
  // open, and lets nothing new open until `resume` in `handleUnlock`.
  try {
    const { ptyManager } = await import('@/lib/terminal/pty-manager');
    await ptyManager.suspend();
  } catch (stopErr) {
    unlockLogger.warn('Error ending the terminals during lock', {
      error: getErrorMessage(stopErr),
    });
  }

  await runsStopped;

  // Nothing is using them now: a backup waiting to be downloaded, or uploaded
  // to be restored, is a readable copy of the data this lock is closing.
  try {
    const { discardTemporaryArchives } = await import('@/lib/backup/temporary-storage');
    await discardTemporaryArchives();
  } catch (discardErr) {
    unlockLogger.warn('Error deleting the temporary archives during lock', {
      error: getErrorMessage(discardErr),
    });
  }

  // Then the job child, while the databases are still open. It has its
  // own handles on all three and its own copy of the key, so a lock that left
  // it running would lock only this process. `suspendProcessor` lets its jobs
  // finish (or hands them back to the queue), waits for this process to apply
  // what they wrote, and keeps anything from starting it again until the
  // unlock (`resumeProcessor` in `handleUnlock`).
  try {
    const { suspendProcessor } = await import('@/lib/background-jobs');
    await suspendProcessor('lock');
  } catch (stopErr) {
    unlockLogger.warn('Error stopping the background job processor during lock', {
      error: getErrorMessage(stopErr),
    });
  }

  // The parent's own interval schedulers (the retention sweep, the danger
  // scan, memory maintenance, the autonomous-room tick) read and write the
  // databases too. Stop them and wait for any run in progress before the
  // handles close, or a sweep dies mid-write and the room tick fails every
  // minute while the instance is locked (#437). `resumeIntervalSchedulers`
  // in `handleUnlock` starts them again.
  try {
    const { suspendIntervalSchedulers } = await import('@/lib/background-jobs');
    await suspendIntervalSchedulers('lock');
  } catch (stopErr) {
    unlockLogger.warn('Error holding the interval schedulers during lock', {
      error: getErrorMessage(stopErr),
    });
  }

  // What those left behind: a store written to in the last two seconds is still
  // to be counted and embedded, and that would start against closed handles.
  // It runs now; what is asked for later waits for `resumeDeferredWork` in
  // `handleUnlock`.
  try {
    await suspendDeferredWork();
  } catch (stopErr) {
    unlockLogger.warn('Error finishing the deferred work during lock', {
      error: getErrorMessage(stopErr),
    });
  }

  // Close database connections through the manager, so the backend and the
  // manager cache both know the handles are gone. Closing the clients
  // directly (as this did) left the backend holding shut handles, which the
  // matching unlock had no way to replace — the lock/unlock cycle wedged the
  // instance exactly the way first-run setup did (bug 64).
  try {
    const { suspendDatabase } = await import('@/lib/database/manager');
    const { closeFailures } = await suspendDatabase();
    if (closeFailures.length > 0) {
      unlockLogger.warn('Not every database closed cleanly during lock', { closeFailures });
    }
  } catch (closeErr) {
    unlockLogger.warn('Error suspending the database during lock', {
      error: getErrorMessage(closeErr),
    });
  }

  // A tab's realtime socket outlives the lock; it hears nothing until
  // `releaseRealtime` in `handleUnlock`.
  holdRealtime();

  // Clear the pepper and set state to locked
  lockDbKey();

  const { startupState } = await import('@/lib/startup/startup-state');
  startupState.setPepperState('needs-passphrase');
  startupState.setPhase('locked');

  unlockLogger.info('Application locked successfully');
  return successResponse({});
}
