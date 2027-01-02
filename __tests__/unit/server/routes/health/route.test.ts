/**
 * `GET /api/health` answers 200 only when start-up has finished and the
 * database can be read (#921).
 *
 * The start-up state and the users repository are the real ones. The fault was
 * hidden while a stand-in repository threw where the real one answers null.
 */

const mockCountDocuments = jest.fn();
const mockFind = jest.fn();
const mockGetDatabaseAsync = jest.fn();

jest.unmock('@/lib/startup/startup-state');
jest.mock('@/lib/logger', () => {
  const log: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  log.child = () => log;
  return { logger: log };
});
jest.mock('@/lib/database/manager', () => ({
  ensureCollection: jest.fn(async () => undefined),
  getDatabaseAsync: () => mockGetDatabaseAsync(),
}));
jest.mock('@/lib/repositories/factory', () => {
  const { UsersRepository } = jest.requireActual('@/lib/database/repositories/users.repository');
  return { getRepositories: () => ({ users: new UsersRepository() }) };
});
jest.mock('@/lib/file-storage/manager', () => ({
  fileStorageManager: { isInitialized: () => true, initialize: jest.fn() },
}));

import { startupState } from '@/lib/startup/startup-state';
import { GET } from '@/server/routes/health/route';

async function health() {
  const res = await GET();
  return { status: res.status, body: await res.json() };
}

/** What the `mark-ready` phase does. */
function finishStartup() {
  startupState.setPhase('complete');
  startupState.markReady();
}

describe('GET /api/health', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCountDocuments.mockResolvedValue(1);
    mockFind.mockResolvedValue([]);
    mockGetDatabaseAsync.mockResolvedValue({
      getCollection: () => ({ countDocuments: mockCountDocuments, find: mockFind }),
    });
    startupState.reset();
    startupState.setPepperState('resolved');
  });

  afterAll(() => startupState.reset());

  it('answers 200 once start-up has finished and the database reads', async () => {
    finishStartup();

    const { status, body } = await health();

    expect(status).toBe(200);
    expect(body.status).toBe('healthy');
    expect(body.services.json.status).toBe('healthy');
  });

  it('answers 200 while a started instance waits for first-run setup', async () => {
    startupState.setPepperState('needs-setup');
    finishStartup();

    expect((await health()).status).toBe(200);
  });

  it('answers 503 when a query on the database fails', async () => {
    finishStartup();
    mockCountDocuments.mockRejectedValue(new Error('database disk image is malformed'));
    mockFind.mockRejectedValue(new Error('database disk image is malformed'));

    const { status, body } = await health();

    expect(status).toBe(503);
    expect(body.status).toBe('unhealthy');
    expect(body.services.json.status).toBe('unhealthy');
    expect(body.services.json.message).toContain('database disk image is malformed');
  });

  it('answers 503 when the database cannot be opened', async () => {
    finishStartup();
    mockGetDatabaseAsync.mockRejectedValue(new Error('file is not a database'));

    const { status, body } = await health();

    expect(status).toBe(503);
    expect(body.services.json.status).toBe('unhealthy');
  });

  it('answers 503 with the reason, and no path, when start-up has failed', async () => {
    startupState.setError("EACCES: permission denied, mkdir '/srv/lighthouse/data'");
    startupState.setPhase('failed');

    const { status, body } = await health();

    expect(status).toBe(503);
    expect(body).toMatchObject({ status: 'unhealthy', startupPhase: 'failed' });
    expect(body.errorMessage).toContain('permission denied');
    expect(JSON.stringify(body)).not.toContain('/srv/lighthouse');
    expect(mockCountDocuments).not.toHaveBeenCalled();
  });

  it('answers 423 while locked, then 503 from the unlock until start-up finishes', async () => {
    startupState.setPepperState('needs-passphrase');
    startupState.setPhase('locked');
    expect((await health()).status).toBe(423);

    // Unlocked: the phase stays `locked` until the migrations phase begins.
    startupState.setPepperState('resolved');
    const { status, body } = await health();
    expect(status).toBe(503);
    expect(body).toMatchObject({ status: 'unhealthy', startupPhase: 'locked' });
    expect(body).not.toHaveProperty('errorMessage');
    expect(mockCountDocuments).not.toHaveBeenCalled();

    startupState.setPhase('migrations');
    expect((await health()).status).toBe(503);

    finishStartup();
    expect((await health()).status).toBe(200);
  });

  it('answers 200 again after a running instance locks itself and is unlocked', async () => {
    finishStartup();
    startupState.setPepperState('needs-passphrase');
    expect((await health()).status).toBe(423);

    startupState.setPepperState('resolved');
    expect((await health()).status).toBe(200);
  });

  it('keeps 409 for an instance-lock conflict and a version block, which also set `failed`', async () => {
    startupState.setVersionGuardBlock({ currentVersion: '5.0.0', highestVersion: '5.1.0' });
    expect(await health()).toMatchObject({ status: 409, body: {
      status: 'version-blocked', startupPhase: 'failed',
      errorMessage: 'Database was last used by Quilltap v5.1.0, but this is v5.0.0',
    } });

    startupState.reset();
    startupState.setPepperState('resolved');
    startupState.setInstanceLockConflict({
      kind: 'held',
      message: 'held',
      pid: 4321,
      hostname: 'workbench',
      environment: 'local',
      startedAt: '2026-01-01T00:00:00.000Z',
      lockPath: 'quilltap.lock',
    });
    expect(await health()).toMatchObject({ status: 409, body: {
      status: 'lock-conflict', startupPhase: 'failed', errorMessage: 'Database locked by another instance (PID 4321, local)',
    } });
  });

  it('answers 409 with the file when one the instance cannot start without is missing', async () => {
    const fileProblem = { file: 'mount-index', cause: 'missing', fileName: 'quilltap-mount-index.db', folder: '/srv/quilltap/data' } as const;
    startupState.setFileProblem(fileProblem);
    const { status, body } = await health();
    expect({ status, body }).toMatchObject({ status: 409, body: { status: 'file-unavailable', fileProblem, startupPhase: 'failed' } });
    // The desktop shell shows this text and nothing else.
    expect(body.errorMessage).toBe(
      'The database file quilltap-mount-index.db is missing from /srv/quilltap/data. Stop Quilltap, put the file back there or restore a backup of it, and start Quilltap again.',
    );

    startupState.setFileProblem({ ...fileProblem, cause: 'empty' });
    expect((await health()).body.errorMessage).toBe(
      'The database file quilltap-mount-index.db in /srv/quilltap/data holds none of your characters. Stop Quilltap, move that file aside, put the original there or restore a backup of it, and start Quilltap again.',
    );
    expect(mockCountDocuments).not.toHaveBeenCalled();
  });
});
