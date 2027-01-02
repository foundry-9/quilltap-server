/**
 * A start-up that has stopped for good — an instance lock conflict, the
 * version guard, the `failed` phase — is refused at once by the readiness
 * gate (`checkServerReadiness`, `lib/api/middleware/context.ts`) with a 503
 * that says why, and the route's handler never runs (#610). A start-up that is
 * still running is waited for; once the wait ends, the request is let through
 * only if start-up has run its migrations, and otherwise answered 503 with
 * Retry-After (#611).
 *
 * Uses the real start-up state.
 */

import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';

// jest.setup.ts mocks the start-up state for every test; this one needs the real one.
jest.mock('@/lib/startup/startup-state', () => jest.requireActual('@/lib/startup/startup-state'));
jest.mock('@/lib/auth/session', () => ({
  getServerSession: jest.fn(async () => ({ user: { id: 'ffffffff-ffff-ffff-ffff-ffffffffffff' } })),
}));
jest.mock('@/lib/repositories/factory', () => ({
  getRepositoriesSafe: jest.fn(async () => ({
    users: { findById: jest.fn(async (id: string) => ({ id })) },
  })),
}));

import { startupState } from '@/lib/startup/startup-state';

const { checkServerReadiness, createContextHandler } = require('@/lib/api/middleware/context');

const LOCK_CONFLICT = {
  kind: 'held' as const,
  message: 'Another Quilltap holds this instance',
  pid: 4242,
  hostname: 'other-machine',
  environment: 'desktop',
  startedAt: '2026-12-10T00:00:00.000Z',
  lockPath: '/tmp/instance/data/quilltap.lock',
};

function request(): Request {
  return new Request('http://localhost:3000/api/v1/chats');
}

let waitSpy: jest.SpiedFunction<typeof startupState.waitForReady>;

beforeEach(() => {
  startupState.reset();
  startupState.setPepperState('resolved');
  waitSpy = jest.spyOn(startupState, 'waitForReady');
});

afterEach(() => {
  waitSpy.mockRestore();
  startupState.reset();
});

describe('a start-up that has stopped for good', () => {
  it('answers 503 at once when the version guard stopped start-up, and the handler never runs', async () => {
    startupState.setVersionGuardBlock({ currentVersion: '4.16.0', highestVersion: '4.17.0' });
    expect(startupState.isReady()).toBe(false);
    const handler = jest.fn(async () => Response.json({ ran: true }));

    const response = await createContextHandler(handler)(request());

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: 'Start-up stopped',
      reason: 'version-blocked',
      errorMessage: 'Database was last used by Quilltap v4.17.0, but this is v4.16.0',
      statusUrl: '/api/v1/system/startup-status',
      versionGuardBlock: { currentVersion: '4.16.0', highestVersion: '4.17.0' },
    });
    expect(handler).not.toHaveBeenCalled();
    expect(waitSpy).not.toHaveBeenCalled();
  });

  it('answers 503 at once after an instance lock conflict', async () => {
    startupState.setInstanceLockConflict(LOCK_CONFLICT);
    const handler = jest.fn(async () => Response.json({ ran: true }));

    const response = await createContextHandler(handler)(request());

    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toMatchObject({
      error: 'Start-up stopped',
      reason: 'lock-conflict',
      errorMessage: 'Database locked by another instance (PID 4242, desktop)',
      instanceLockConflict: { ...LOCK_CONFLICT, lockPath: 'a path on the server' },
    });
    expect(handler).not.toHaveBeenCalled();
    expect(waitSpy).not.toHaveBeenCalled();
  });

  it('answers 503 at once when a file of the instance is missing', async () => {
    const fileProblem = { file: 'mount-index', cause: 'missing', fileName: 'quilltap-mount-index.db', folder: '/srv/quilltap/data' } as const;
    startupState.setFileProblem(fileProblem);
    const handler = jest.fn(async () => Response.json({ ran: true }));

    const response = await createContextHandler(handler)(request());

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      error: 'Start-up stopped',
      reason: 'file-unavailable',
      errorMessage: expect.stringMatching(/^The database file quilltap-mount-index\.db is missing from .* restore a backup of it/),
      fileProblem: { file: 'mount-index', cause: 'missing', fileName: 'quilltap-mount-index.db' },
    });
    expect(handler).not.toHaveBeenCalled();
    expect(waitSpy).not.toHaveBeenCalled();
  });

  it('answers 503 at once in the failed phase', async () => {
    startupState.setError('Migrations could not be read');
    startupState.setPhase('failed');
    const handler = jest.fn(async () => Response.json({ ran: true }));

    const response = await createContextHandler(handler)(request());

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: 'Start-up stopped',
      reason: 'failed',
      errorMessage: 'Migrations could not be read',
      statusUrl: '/api/v1/system/startup-status',
    });
    expect(handler).not.toHaveBeenCalled();
    expect(waitSpy).not.toHaveBeenCalled();
  });

  it('gives the plugin routes the same answer through checkServerReadiness', async () => {
    startupState.setVersionGuardBlock({ currentVersion: '4.16.0', highestVersion: '4.17.0' });
    const gate = await checkServerReadiness();
    expect(gate.status).toBe(503);
    expect((await gate.json()).reason).toBe('version-blocked');
  });

  it('refuses a request that was waiting when start-up failed', async () => {
    startupState.setPhase('migrations');
    const handler = jest.fn(async () => Response.json({ ran: true }));

    const pending = createContextHandler(handler)(request());
    // Let the request reach its wait, then fail start-up (which ends the wait).
    await new Promise((resolve) => setImmediate(resolve));
    expect(waitSpy).toHaveBeenCalledTimes(1);
    startupState.setError('Fatal error initializing services');
    startupState.setPhase('failed');

    const response = await pending;
    expect(response.status).toBe(503);
    expect((await response.json()).reason).toBe('failed');
    expect(handler).not.toHaveBeenCalled();
  });

  it('still answers 423 first while the instance is locked', async () => {
    startupState.setError('Fatal error initializing services');
    startupState.setPhase('failed');
    startupState.setPepperState('needs-passphrase');

    const gate = await checkServerReadiness();
    expect(gate.status).toBe(423);
  });
});

describe('a start-up that is still running', () => {
  it('waits for it and lets the request through when it becomes ready', async () => {
    startupState.setPhase('plugins');
    const handler = jest.fn(async () => Response.json({ ran: true }));

    const pending = createContextHandler(handler)(request());
    await new Promise((resolve) => setImmediate(resolve));
    expect(waitSpy).toHaveBeenCalledWith(30000);
    startupState.setPhase('complete');
    startupState.markReady();

    const response = await pending;
    expect(response.status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('answers 503 with Retry-After when the 30-second wait ends with migrations still to run (#611)', async () => {
    startupState.markStartupMigrationsPending();
    startupState.setPhase('migrations');
    waitSpy.mockResolvedValueOnce(false);
    const handler = jest.fn(async () => Response.json({ ran: true }));

    const response = await createContextHandler(handler)(request());

    expect(response.status).toBe(503);
    expect(response.headers.get('Retry-After')).toBe('5');
    expect(await response.json()).toEqual({
      error: 'Start-up in progress',
      phase: 'migrations',
      statusUrl: '/api/v1/system/startup-status',
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it('lets the request through when the 30-second wait ends after the migrations have run', async () => {
    startupState.markStartupMigrationsPending();
    startupState.markStartupMigrationsSettled();
    startupState.setPhase('plugins');
    waitSpy.mockResolvedValueOnce(false);
    const handler = jest.fn(async () => Response.json({ ran: true }));

    const response = await createContextHandler(handler)(request());

    expect(response.status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('does not count a ready instance as stopped', () => {
    startupState.setPhase('complete');
    startupState.markReady();
    expect(startupState.getStartupStop()).toBeNull();
  });
});
