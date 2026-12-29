/**
 * Regression coverage for bug 64 — the unlock route's teardown wiring.
 *
 * First-run setup and auto-lock both had to close the database: setup because
 * it replaces the files with SQLCipher-encrypted copies, lock because the
 * pepper is about to leave memory. Both reached straight for
 * `closeSQLiteClient()`, which respects only the client singleton's
 * invariant — the backend went on caching the shut handle and the manager
 * went on handing out that backend, so every repository call threw
 * "The database connection is not open" until the process restarted.
 *
 * These tests pin the wiring, not the plumbing underneath it (which
 * `__tests__/unit/lib/database/suspend-resume-reconnect.test.ts` covers):
 * teardown goes through the manager, all three databases are converted, the
 * app is reopened before success is reported, and the raw client closers are
 * never called from here again.
 */

import { POST } from '@/server/routes/v1/system/unlock/route';
import {
  suspendDatabase,
  resumeDatabase,
} from '@/lib/database/manager';
import { closeSQLiteClient } from '@/lib/database/backends/sqlite/client';
import { closeLLMLogsSQLiteClient } from '@/lib/database/backends/sqlite/llm-logs-client';
import { convertDatabaseToEncrypted } from '@/lib/startup/db-encryption-converter';
import { getDatabaseEncryptionState } from '@/lib/startup/db-encryption-state';
import { setupDbKey, getDbKeyState, getHasUserPassphrase, lockDbKey, unlockDbKey } from '@/lib/startup/dbkey';
import {
  ensureProcessorRunning,
  resumeIntervalSchedulers,
  resumeProcessor,
  suspendIntervalSchedulers,
  suspendProcessor,
} from '@/lib/background-jobs';
import { startupState } from '@/lib/startup/startup-state';
import { discardTemporaryArchives } from '@/lib/backup/temporary-storage';
import { ptyManager } from '@/lib/terminal/pty-manager';
import { deferWork, resumeDeferredWork } from '@/lib/process/deferred-work';
import { allowRunsAfterUnlock, runStoppable } from '@/lib/process/stoppable-runs';
import { runServerStartup } from '@/lib/startup/run-phases';

jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});

jest.mock('@/lib/background-jobs', () => ({
  ensureProcessorRunning: jest.fn(),
  suspendProcessor: jest.fn(async () => true),
  resumeProcessor: jest.fn(),
  suspendIntervalSchedulers: jest.fn(async () => undefined),
  resumeIntervalSchedulers: jest.fn(),
}));
jest.mock('@/lib/backup/temporary-storage', () => ({ discardTemporaryArchives: jest.fn(async () => undefined) }));
jest.mock('@/lib/terminal/pty-manager', () => ({
  ptyManager: { suspend: jest.fn(async () => undefined), resume: jest.fn() },
}));
jest.mock('@/lib/database/backends/sqlite/client', () => ({
  closeSQLiteClient: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-client', () => ({
  closeLLMLogsSQLiteClient: jest.fn(),
}));
jest.mock('@/lib/startup/db-encryption-converter', () => ({
  convertDatabaseToEncrypted: jest.fn(),
}));
jest.mock('@/lib/startup/db-encryption-state', () => ({
  getDatabaseEncryptionState: jest.fn(() => 'plaintext'),
}));
jest.mock('@/lib/startup/dbkey', () => ({
  setupDbKey: jest.fn(() => ({ pepper: 'test-pepper-base64' })),
  getDbKeyState: jest.fn(() => 'resolved'),
  getHasUserPassphrase: jest.fn(() => true),
  lockDbKey: jest.fn(),
  unlockDbKey: jest.fn(() => true),
  storeEnvPepperInDbKey: jest.fn(),
  changePassphrase: jest.fn(),
  INTERNAL_PASSPHRASE: 'internal',
}));
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    setPepperState: jest.fn(),
    getPepperState: jest.fn(() => 'resolved'),
    getPhase: jest.fn(() => 'complete'),
    setPhase: jest.fn(),
    isReady: jest.fn(() => true),
    getStats: jest.fn(() => ({ error: null })),
    setError: jest.fn(),
  },
}));
// Start-up itself: the unlock route runs it for a start that stopped at the
// passphrase prompt, and must not run it again after an auto-lock (#422).
// Mocked at runServerStartup, the call itself: the route calls it directly
// (the former instrumentation.ts `register()`, whose NEXT_RUNTIME guard made a
// call through it a silent no-op once the route left Next's bundles, is gone).
jest.mock('@/lib/startup/run-phases', () => ({
  runServerStartup: jest.fn(async () => undefined),
}));
jest.mock('@/lib/startup/progress', () => ({
  startupProgress: { setCurrent: jest.fn(), publish: jest.fn() },
}));
jest.mock('@/lib/paths', () => ({
  getSQLiteDatabasePath: () => '/data/quilltap.db',
  getLLMLogsDatabasePath: () => '/data/llm-logs.db',
  getMountIndexDatabasePath: () => '/data/mount-index.db',
}));
jest.mock('fs', () => ({
  __esModule: true,
  default: { existsSync: jest.fn(() => true) },
  existsSync: jest.fn(() => true),
}));

function postRequest(action: string, body: Record<string, unknown> = {}) {
  return {
    method: 'POST',
    url: `http://localhost/api/v1/system/unlock?action=${action}`,
    json: async () => body,
  } as unknown as Parameters<typeof POST>[0];
}

describe('bug 64 — unlock route teardown wiring', () => {
  /** The key's state, which a lock and an unlock change. */
  let keyState: string;

  beforeEach(() => {
    jest.clearAllMocks();
    allowRunsAfterUnlock();
    resumeDeferredWork();
    process.env.ENCRYPTION_MASTER_PEPPER = 'dGVzdC1wZXBwZXItMzItYnl0ZXMtZm9yLXRlc3Rpbmch';
    jest.mocked(setupDbKey).mockReturnValue({ pepper: 'test-pepper-base64' } as never);
    keyState = 'resolved';
    jest.mocked(getDbKeyState).mockImplementation(() => keyState as never);
    jest.mocked(lockDbKey).mockImplementation(() => { keyState = 'needs-passphrase'; });
    jest.mocked(getHasUserPassphrase).mockReturnValue(true);
    jest.mocked(getDatabaseEncryptionState).mockReturnValue('plaintext' as never);
    jest.mocked(suspendDatabase).mockResolvedValue({ suspended: true, closeFailures: [] });
    jest.mocked(resumeDatabase).mockResolvedValue({} as never);
    jest.mocked(suspendProcessor).mockResolvedValue(true);
    jest.mocked(suspendIntervalSchedulers).mockResolvedValue(undefined);
    jest.mocked(unlockDbKey).mockImplementation(() => { keyState = 'resolved'; return true; });
    jest.mocked(startupState.getPhase).mockReturnValue('complete');
    jest.mocked(startupState.isReady).mockReturnValue(true);
    jest.mocked(startupState.getStats).mockReturnValue({ error: null } as never);
  });

  afterEach(() => {
    delete process.env.ENCRYPTION_MASTER_PEPPER;
  });

  describe('?action=setup', () => {
    it('tears down through the manager and reopens before returning', async () => {
      const res = await POST(postRequest('setup', { passphrase: '' }));
      const body = await res.json();

      expect(suspendDatabase).toHaveBeenCalled();
      expect(resumeDatabase).toHaveBeenCalled();
      expect(res.status).toBe(200);
      expect(body.pepper).toBe('test-pepper-base64');
      expect(body.requiresRestart).toBe(false);
    });

    it('never closes the client behind the backend’s back', async () => {
      await POST(postRequest('setup', { passphrase: '' }));

      expect(closeSQLiteClient).not.toHaveBeenCalled();
      expect(closeLLMLogsSQLiteClient).not.toHaveBeenCalled();
    });

    it('encrypts all three databases, mount index included', async () => {
      await POST(postRequest('setup', { passphrase: '' }));

      const converted = jest.mocked(convertDatabaseToEncrypted).mock.calls.map(c => c[0]);
      expect(converted).toEqual([
        '/data/quilltap.db',
        '/data/llm-logs.db',
        '/data/mount-index.db',
      ]);
    });

    it('converts nothing when a database did not close cleanly', async () => {
      // A handle whose close failed may still be open on its file; replacing
      // the file under it would lose whatever it writes next. Phase -0.5b
      // converts at the next start instead, before anything opens the files.
      jest.mocked(suspendDatabase).mockResolvedValue({ suspended: true, closeFailures: ['mount index'] });

      const res = await POST(postRequest('setup', { passphrase: '' }));
      const body = await res.json();

      expect(convertDatabaseToEncrypted).not.toHaveBeenCalled();
      expect(resumeDatabase).toHaveBeenCalled();
      expect(res.status).toBe(200);
      expect(body.pepper).toBe('test-pepper-base64');
    });

    it('still hands back the one-time key when the reopen fails', async () => {
      jest.mocked(resumeDatabase).mockRejectedValue(new Error('nope') as never);

      const res = await POST(postRequest('setup', { passphrase: '' }));
      const body = await res.json();

      // The key is displayed exactly once; swallowing it behind a 500 would
      // cost the user their only disaster-recovery copy.
      expect(res.status).toBe(200);
      expect(body.pepper).toBe('test-pepper-base64');
      expect(body.requiresRestart).toBe(true);
    });

    it('wakes the job processor once the database is reopened', async () => {
      // Jobs enqueued before setup wait for the pepper; nothing else starts
      // the job child on a first run until the next restart.
      await POST(postRequest('setup', { passphrase: '' }));

      expect(ensureProcessorRunning).toHaveBeenCalledTimes(1);
      expect(jest.mocked(resumeDatabase).mock.invocationCallOrder[0])
        .toBeLessThan(jest.mocked(ensureProcessorRunning).mock.invocationCallOrder[0]);
    });

    it('does not wake the job processor when a restart is required', async () => {
      jest.mocked(resumeDatabase).mockRejectedValue(new Error('nope') as never);

      await POST(postRequest('setup', { passphrase: '' }));

      expect(ensureProcessorRunning).not.toHaveBeenCalled();
    });
  });

  describe('?action=lock', () => {
    it('suspends through the manager rather than closing clients directly', async () => {
      const res = await POST(postRequest('lock'));

      expect(res.status).toBe(200);
      expect(suspendDatabase).toHaveBeenCalled();
      expect(closeSQLiteClient).not.toHaveBeenCalled();
      expect(closeLLMLogsSQLiteClient).not.toHaveBeenCalled();
      expect(lockDbKey).toHaveBeenCalled();
    });

    it('stops the job child first: before the databases close and before the key is cleared', async () => {
      // The child has its own handles on the databases and its own copy of the
      // key. Its results are applied by this process, which needs the
      // databases open, so the order is child, databases, key.
      const res = await POST(postRequest('lock'));

      expect(res.status).toBe(200);
      const order = (fn: unknown) => jest.mocked(fn as jest.Mock).mock.invocationCallOrder[0];
      expect(suspendProcessor).toHaveBeenCalledTimes(1);
      expect(order(suspendProcessor)).toBeLessThan(order(suspendDatabase));
      expect(order(suspendDatabase)).toBeLessThan(order(lockDbKey));
    });

    it('ends the terminals, and waits for them, before anything else is closed', async () => {
      let terminalsGone!: () => void;
      jest.mocked(ptyManager.suspend).mockReturnValueOnce(new Promise<void>(resolve => { terminalsGone = resolve; }));

      const locking = POST(postRequest('lock'));
      await new Promise(resolve => setImmediate(resolve));
      expect(ptyManager.suspend).toHaveBeenCalledTimes(1);
      expect(suspendProcessor).not.toHaveBeenCalled();
      expect(suspendDatabase).not.toHaveBeenCalled();

      terminalsGone();
      expect((await locking).status).toBe(200);
      expect(suspendDatabase).toHaveBeenCalled();
    });

    it('stops the runs in progress, waits for them to save, and begins none until the unlock', async () => {
      let saved!: () => void;
      const run = runStoppable('reply', async (signal) => {
        await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve()));
        await new Promise<void>(resolve => { saved = resolve; });
      });

      const locking = POST(postRequest('lock'));
      await new Promise(resolve => setImmediate(resolve));
      expect(suspendProcessor).not.toHaveBeenCalled();
      expect(suspendDatabase).not.toHaveBeenCalled();

      expect(discardTemporaryArchives).not.toHaveBeenCalled();
      saved();
      await run;
      expect((await locking).status).toBe(200);
      // Once nothing uses them: the backups and uploads waiting on disk.
      expect(discardTemporaryArchives).toHaveBeenCalledTimes(1);
      expect(suspendDatabase).toHaveBeenCalled();
      await expect(runStoppable('late', async () => 'ran')).rejects.toThrow('locked');

      await POST(postRequest('unlock', { passphrase: 'hunter2hunter2' }));
      await expect(runStoppable('after', async () => 'ran')).resolves.toBe('ran');
    });

    describe('while something must finish', () => {
      const openRestore = () => {
        let finish!: () => void;
        const run = runStoppable('restore', () => new Promise<void>(resolve => { finish = resolve; }), { mustFinish: 'a backup is being restored' });
        return { run, finish: () => finish() };
      };

      it('refuses a lock asked for by hand with a sentence, and leaves everything running', async () => {
        const { run, finish } = openRestore();
        const res = await POST(postRequest('lock'));
        expect(res.status).toBe(409);
        expect(await res.json()).toEqual({
          error: 'Quilltap cannot lock yet because a backup is being restored. Try again when it has finished.',
          code: 'LOCK_MUST_WAIT',
        });
        expect(ptyManager.suspend).not.toHaveBeenCalled();
        expect(suspendDatabase).not.toHaveBeenCalled();
        expect(lockDbKey).not.toHaveBeenCalled();
        finish();
        await run;
      });

      it('has an auto-lock wait, holding nothing up, and lock the moment it ends', async () => {
        const { run, finish } = openRestore();
        const locking = POST(postRequest('lock', { auto: true }));
        await new Promise(resolve => setImmediate(resolve));
        expect(ptyManager.suspend).not.toHaveBeenCalled();
        // The turn is free: a lock by hand is answered at once.
        expect((await POST(postRequest('lock'))).status).toBe(409);

        finish();
        await run;
        expect((await locking).status).toBe(200);
        expect(lockDbKey).toHaveBeenCalledTimes(1);
      });
    });

    it('still locks when the terminals could not be ended cleanly', async () => {
      jest.mocked(ptyManager.suspend).mockRejectedValueOnce(new Error('no'));

      const res = await POST(postRequest('lock'));

      expect(res.status).toBe(200);
      expect(lockDbKey).toHaveBeenCalled();
    });

    it('waits for the job child to be gone before it closes the databases', async () => {
      let childGone!: () => void;
      jest.mocked(suspendProcessor).mockReturnValue(new Promise<boolean>(resolve => { childGone = () => resolve(true); }));

      const locking = POST(postRequest('lock'));
      await new Promise(resolve => setImmediate(resolve));
      expect(suspendProcessor).toHaveBeenCalled();
      expect(suspendDatabase).not.toHaveBeenCalled();
      expect(lockDbKey).not.toHaveBeenCalled();

      childGone();
      const res = await locking;

      expect(res.status).toBe(200);
      expect(suspendDatabase).toHaveBeenCalled();
      expect(lockDbKey).toHaveBeenCalled();
    });

    it('holds the interval schedulers, and waits for them, before the databases close (#437)', async () => {
      let schedulersSettled!: () => void;
      jest.mocked(suspendIntervalSchedulers).mockReturnValue(new Promise<void>(resolve => { schedulersSettled = resolve; }));

      const locking = POST(postRequest('lock'));
      await new Promise(resolve => setImmediate(resolve));
      expect(suspendIntervalSchedulers).toHaveBeenCalledTimes(1);
      expect(suspendDatabase).not.toHaveBeenCalled();

      schedulersSettled();
      const res = await locking;

      expect(res.status).toBe(200);
      expect(suspendDatabase).toHaveBeenCalled();
    });

    it('finishes the deferred work before the databases close, and keeps what comes later for the unlock', async () => {
      const waiting = jest.fn(async () => { expect(suspendDatabase).not.toHaveBeenCalled(); });
      deferWork('test: waiting', 60_000, waiting);
      expect((await POST(postRequest('lock'))).status).toBe(200);
      expect(waiting).toHaveBeenCalledTimes(1);
      expect(jest.mocked(suspendProcessor).mock.invocationCallOrder[0]).toBeLessThan(waiting.mock.invocationCallOrder[0]);

      const late = jest.fn(async () => undefined);
      deferWork('test: late', 0, late);
      await new Promise(resolve => setTimeout(resolve, 10));
      expect(late).not.toHaveBeenCalled();
      await POST(postRequest('unlock', { passphrase: 'hunter2hunter2' }));
      expect(late).toHaveBeenCalledTimes(1);
      expect(jest.mocked(resumeDatabase).mock.invocationCallOrder[0]).toBeLessThan(late.mock.invocationCallOrder[0]);
    });

    it('still locks when the job child could not be stopped cleanly', async () => {
      jest.mocked(suspendProcessor).mockRejectedValue(new Error('no'));

      const res = await POST(postRequest('lock'));

      expect(res.status).toBe(200);
      expect(suspendDatabase).toHaveBeenCalled();
      expect(lockDbKey).toHaveBeenCalled();
    });

    it('leaves the job child alone when there is nothing to lock', async () => {
      jest.mocked(getHasUserPassphrase).mockReturnValue(false);

      const res = await POST(postRequest('lock'));

      expect(res.status).toBe(400);
      expect(suspendProcessor).not.toHaveBeenCalled();
    });
  });

  describe('?action=unlock', () => {
    beforeEach(() => { keyState = 'needs-passphrase'; });

    it('resumes the suspended database so no restart is needed', async () => {
      const res = await POST(postRequest('unlock', { passphrase: 'hunter2hunter2' }));

      expect(res.status).toBe(200);
      expect(resumeDatabase).toHaveBeenCalled();
    });

    it('lets the job processor go again once the databases are open', async () => {
      const res = await POST(postRequest('unlock', { passphrase: 'hunter2hunter2' }));

      expect(res.status).toBe(200);
      expect(resumeProcessor).toHaveBeenCalledTimes(1);
      expect(jest.mocked(resumeDatabase).mock.invocationCallOrder[0])
        .toBeLessThan(jest.mocked(resumeProcessor).mock.invocationCallOrder[0]);
    });

    it('starts the held interval schedulers again once the databases are open (#437)', async () => {
      const res = await POST(postRequest('unlock', { passphrase: 'hunter2hunter2' }));

      expect(res.status).toBe(200);
      expect(resumeIntervalSchedulers).toHaveBeenCalledTimes(1);
      expect(jest.mocked(resumeDatabase).mock.invocationCallOrder[0])
        .toBeLessThan(jest.mocked(resumeIntervalSchedulers).mock.invocationCallOrder[0]);
    });

    it('stays locked, not half-unlocked, when the databases could not be reopened', async () => {
      jest.mocked(resumeDatabase).mockRejectedValue(new Error('nope') as never);

      const res = await POST(postRequest('unlock', { passphrase: 'hunter2hunter2' }));

      expect(res.status).toBe(500);
      // The key is cleared again and nothing is told the pepper is resolved.
      expect(lockDbKey).toHaveBeenCalled();
      expect(startupState.setPepperState).not.toHaveBeenCalledWith('resolved');
    });

    it('waits for a lock still draining the job child before it unlocks', async () => {
      keyState = 'resolved';
      // Unlocking inside that window would restart the child just before the
      // lock clears the key.
      let childGone!: () => void;
      jest.mocked(suspendProcessor).mockReturnValue(new Promise<boolean>(resolve => { childGone = () => resolve(true); }));

      const locking = POST(postRequest('lock'));
      await new Promise(resolve => setImmediate(resolve));
      const unlocking = POST(postRequest('unlock', { passphrase: 'hunter2hunter2' }));
      await new Promise(resolve => setImmediate(resolve));
      expect(unlockDbKey).not.toHaveBeenCalled();
      expect(resumeProcessor).not.toHaveBeenCalled();

      childGone();
      expect((await locking).status).toBe(200);
      expect((await unlocking).status).toBe(200);
      const order = (fn: unknown) => jest.mocked(fn as jest.Mock).mock.invocationCallOrder[0];
      expect(order(lockDbKey)).toBeLessThan(order(unlockDbKey));
      expect(order(lockDbKey)).toBeLessThan(order(resumeProcessor));
    });

    it('has a lock asked for mid-unlock wait its turn, so it ends with its holds in force', async () => {
      // `unlockDbKey` resolves the key before the databases are back, so a
      // second tab's lock could begin there and lose its holds to this unlock.
      let reopened!: () => void;
      jest.mocked(resumeDatabase).mockReturnValue(new Promise(resolve => { reopened = () => resolve({} as never); }) as never);

      const unlocking = POST(postRequest('unlock', { passphrase: 'hunter2hunter2' }));
      await new Promise(resolve => setImmediate(resolve));
      const locking = POST(postRequest('lock', { auto: true }));
      await new Promise(resolve => setImmediate(resolve));
      expect(ptyManager.suspend).not.toHaveBeenCalled();

      reopened();
      expect((await unlocking).status).toBe(200);
      expect((await locking).status).toBe(200);
      const order = (fn: unknown) => jest.mocked(fn as jest.Mock).mock.invocationCallOrder[0];
      expect(order(ptyManager.resume)).toBeLessThan(order(ptyManager.suspend));
      expect(order(resumeProcessor)).toBeLessThan(order(suspendProcessor));
      await expect(runStoppable('late', async () => 'ran')).rejects.toThrow('locked');
    });

    it('holds a lock off while the deferred start-up runs', async () => {
      jest.mocked(startupState.getPhase).mockReturnValue('locked' as never);
      jest.mocked(resumeDatabase).mockResolvedValue(null as never);
      let started!: () => void;
      jest.mocked(runServerStartup).mockReturnValueOnce(new Promise(resolve => { started = () => resolve({} as never); }));
      expect((await POST(postRequest('unlock', { passphrase: 'hunter2hunter2' }))).status).toBe(200);

      const refused = await POST(postRequest('lock'));
      expect(refused.status).toBe(409);
      expect((await refused.json()).error).toContain('Quilltap is still starting up');
      while (!started) await new Promise(resolve => setImmediate(resolve));
      started();
      await new Promise(resolve => setImmediate(resolve));
      expect((await POST(postRequest('lock'))).status).toBe(200);
    });

    it('keeps the job processor and the terminals held when the databases could not be reopened', async () => {
      jest.mocked(resumeDatabase).mockRejectedValue(new Error('nope') as never);

      const res = await POST(postRequest('unlock', { passphrase: 'hunter2hunter2' }));

      expect(res.status).toBe(500);
      expect(resumeProcessor).not.toHaveBeenCalled();
      expect(ptyManager.resume).not.toHaveBeenCalled();
    });

    describe('start-up (#422)', () => {
      /** Let the route's deferred `setImmediate` start-up run, if it queued one. */
      const afterDeferredWork = () => new Promise<void>((resolve) => setImmediate(() => setImmediate(resolve)));

      /** The phase as `handleLock` leaves it, tracking what the route sets after. */
      function lockedPhase(): void {
        let phase = 'locked';
        jest.mocked(startupState.getPhase).mockImplementation(() => phase as never);
        jest.mocked(startupState.setPhase).mockImplementation((next) => { phase = next; });
      }

      it('does not run start-up again after an auto-lock: the phase goes back to complete', async () => {
        // Start-up completed, then the instance was locked. `resumeDatabase()`
        // hands back the backend that lock suspended.
        lockedPhase();

        const res = await POST(postRequest('unlock', { passphrase: 'hunter2hunter2' }));
        await afterDeferredWork();

        expect(res.status).toBe(200);
        expect(runServerStartup).toHaveBeenCalledTimes(0);
        expect(startupState.setPhase).toHaveBeenCalledWith('complete');
        expect(startupState.getPhase()).toBe('complete');
      });

      it('runs start-up zero times across a lock and then an unlock', async () => {
        keyState = 'resolved';
        let phase = 'complete';
        jest.mocked(startupState.getPhase).mockImplementation(() => phase as never);
        jest.mocked(startupState.setPhase).mockImplementation((next) => { phase = next; });

        const locked = await POST(postRequest('lock'));
        expect(locked.status).toBe(200);
        expect(phase).toBe('locked');

        const unlocked = await POST(postRequest('unlock', { passphrase: 'hunter2hunter2' }));
        await afterDeferredWork();

        expect(unlocked.status).toBe(200);
        expect(phase).toBe('complete');
        expect(runServerStartup).toHaveBeenCalledTimes(0);
        expect(resumeProcessor).toHaveBeenCalledTimes(1);
      });

      it('stays out of start-up over any number of locks and unlocks', async () => {
        keyState = 'resolved';
        let phase = 'complete';
        jest.mocked(startupState.getPhase).mockImplementation(() => phase as never);
        jest.mocked(startupState.setPhase).mockImplementation((next) => { phase = next; });

        for (let round = 0; round < 3; round++) {
          expect((await POST(postRequest('lock'))).status).toBe(200);
          expect((await POST(postRequest('unlock', { passphrase: 'hunter2hunter2' }))).status).toBe(200);
          await afterDeferredWork();
          expect(phase).toBe('complete');
        }

        expect(runServerStartup).toHaveBeenCalledTimes(0);
      });

      it('still runs the deferred start-up, once, for a start that stopped at the passphrase prompt', async () => {
        // Nothing was ever opened in this process, so there is no backend to
        // resume and start-up has everything still to do.
        lockedPhase();
        jest.mocked(resumeDatabase).mockResolvedValue(null as never);
        jest.mocked(startupState.isReady).mockReturnValue(false);
        // As in the server's process: NEXT_RUNTIME is not defined there, so
        // nothing on this path may depend on it.
        expect(process.env.NEXT_RUNTIME).toBeUndefined();

        const res = await POST(postRequest('unlock', { passphrase: 'hunter2hunter2' }));
        await afterDeferredWork();

        expect(res.status).toBe(200);
        expect(runServerStartup).toHaveBeenCalledTimes(1);
        expect(startupState.setPhase).not.toHaveBeenCalledWith('complete');
      });

      it('does not call a failed start-up complete, and does not run it again', async () => {
        lockedPhase();
        jest.mocked(startupState.isReady).mockReturnValue(false);
        jest.mocked(startupState.getStats).mockReturnValue({ error: 'migrations failed' } as never);

        const res = await POST(postRequest('unlock', { passphrase: 'hunter2hunter2' }));
        await afterDeferredWork();

        expect(res.status).toBe(200);
        expect(runServerStartup).toHaveBeenCalledTimes(0);
        expect(startupState.getPhase()).toBe('failed');
      });

      it('leaves the phase alone when it was not locked', async () => {
        const res = await POST(postRequest('unlock', { passphrase: 'hunter2hunter2' }));
        await afterDeferredWork();

        expect(res.status).toBe(200);
        expect(runServerStartup).not.toHaveBeenCalled();
        expect(startupState.setPhase).not.toHaveBeenCalled();
      });
    });

    it('keeps the job processor held on a wrong passphrase', async () => {
      jest.mocked(unlockDbKey).mockReturnValue(false as never);

      const res = await POST(postRequest('unlock', { passphrase: 'not-the-passphrase' }));

      expect(res.status).toBe(401);
      expect(resumeProcessor).not.toHaveBeenCalled();
    });
  });
});
