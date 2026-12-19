/**
 * The runner's bootstrap path (#712). A wholly new instance is created at
 * the current schema and its migrations settled without running; the runner
 * then runs only what the bootstrap left. Any other database, and a
 * bootstrap that fails, goes through the migration chain.
 *
 * Guards:
 *   - migrations/index.ts (when the bootstrap is asked, and what follows it)
 *   - migrations/bootstrap/index.ts (`createInstanceAtCurrentSchema`, mocked here;
 *     the real one is held by bootstrap-matches-chain.integration.test.ts)
 */

import type { Migration, MigrationRecord, MigrationResult, MigrationState } from '../../../migrations/types';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/progress', () => ({
  beginMigration: jest.fn(),
  endMigration: jest.fn(),
  reportProgress: jest.fn(),
}));

jest.mock('../../../migrations/lib/database-utils', () => ({
  closeDatabase: jest.fn(),
  waitForDatabaseReady: jest.fn(async () => true),
  detectDatabaseBackend: jest.fn(() => 'sqlite'),
  isMainDatabaseEmpty: jest.fn(() => true),
}));

jest.mock('../../../migrations/state', () => ({
  loadMigrationState: jest.fn(),
  isMigrationCompleted: jest.fn((state: MigrationState, id: string) =>
    state.completedMigrations.some((r) => r.id === id)
  ),
  recordCompletedMigration: jest.fn(async (state: MigrationState, result: MigrationResult) => ({
    ...state,
    completedMigrations: [
      ...state.completedMigrations,
      { id: result.id, completedAt: '', quilltapVersion: '9.9.9', itemsAffected: 0, message: '' },
    ],
  })),
  recordBaselinedMigrations: jest.fn(async (state: MigrationState) => state),
  getQuilltapVersion: jest.fn(() => '9.9.9'),
  readFreshRunVersion: jest.fn(() => null),
  writeFreshRunVersion: jest.fn(),
  clearFreshRunVersion: jest.fn(),
}));

jest.mock('../../../migrations/scripts', () => ({
  migrations: [] as unknown[],
}));

jest.mock('../../../migrations/bootstrap', () => ({
  createInstanceAtCurrentSchema: jest.fn(),
}));

import { MigrationRunner } from '../../../migrations';
import { createInstanceAtCurrentSchema } from '../../../migrations/bootstrap';
import { isMainDatabaseEmpty } from '../../../migrations/lib/database-utils';
import { beginMigration, endMigration } from '../../../migrations/lib/progress';
import { loadMigrationState, readFreshRunVersion, recordBaselinedMigrations } from '../../../migrations/state';
import { migrations as registry } from '../../../migrations/scripts';

const bootstrap = createInstanceAtCurrentSchema as jest.Mock;

function result(id: string): MigrationResult {
  return { id, success: true, itemsAffected: 1, message: 'ok', durationMs: 0, timestamp: new Date().toISOString() };
}

function migration(id: string, overrides: Partial<Migration> = {}): Migration & { run: jest.Mock } {
  return {
    id,
    description: id,
    introducedInVersion: '1.0.0',
    shouldRun: async () => true,
    run: jest.fn(async () => result(id)),
    ...overrides,
  } as Migration & { run: jest.Mock };
}

function record(id: string): MigrationRecord {
  return { id, completedAt: '', quilltapVersion: '9.9.9', itemsAffected: 0, message: 'settled' };
}

function setRegistry(list: Migration[]): void {
  const arr = registry as Migration[];
  arr.length = 0;
  arr.push(...list);
}

function setLedger(records: MigrationRecord[]): void {
  (loadMigrationState as jest.Mock).mockResolvedValue({
    completedMigrations: records,
    lastChecked: '',
    quilltapVersion: 'test',
  });
}

/** The bootstrap settles every migration it is given that is not a provisioner. */
function bootstrapSettlesAllButProvisioners(): void {
  bootstrap.mockImplementation((state: MigrationState, migrations: Migration[]) => {
    const settled = migrations.filter((m) => !m.provisionsNewInstance).map((m) => m.id);
    return {
      created: true,
      settled,
      state: { ...state, completedMigrations: [...state.completedMigrations, ...settled.map(record)] },
    };
  });
}

describe('the migration runner on a new instance', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (isMainDatabaseEmpty as jest.Mock).mockReturnValue(true);
    (readFreshRunVersion as jest.Mock).mockReturnValue(null);
    setLedger([]);
  });

  it('creates it at the current schema and runs only what the bootstrap left', async () => {
    const schema = migration('sqlite-initial-schema-v1');
    const addColumn = migration('add-column-v1', { dependsOn: ['sqlite-initial-schema-v1'] });
    const provision = migration('provision-store-v1', {
      dependsOn: ['add-column-v1'],
      provisionsNewInstance: true,
    });
    setRegistry([schema, addColumn, provision]);
    bootstrapSettlesAllButProvisioners();

    const run = await new MigrationRunner().runMigrations();

    expect(run.success).toBe(true);
    expect(schema.run).not.toHaveBeenCalled();
    expect(addColumn.run).not.toHaveBeenCalled();
    expect(provision.run).toHaveBeenCalledTimes(1);
    expect(run.createdAtCurrentSchema).toEqual(['sqlite-initial-schema-v1', 'add-column-v1']);
    expect(run.migrationsRun).toBe(1);
    expect(run.results.map((r) => r.id)).toEqual(['provision-store-v1']);
  });

  it('names the bootstrap on the loading screen while it works', async () => {
    setRegistry([migration('sqlite-initial-schema-v1')]);
    bootstrapSettlesAllButProvisioners();

    await new MigrationRunner().runMigrations();

    expect(beginMigration).toHaveBeenCalledWith('subsystem:migrations:bootstrap');
    expect(endMigration).toHaveBeenCalled();
  });

  it('reports the database as changed once, when the bootstrap has created it', async () => {
    setRegistry([
      migration('sqlite-initial-schema-v1'),
      migration('provision-a-v1', { provisionsNewInstance: true }),
      migration('provision-b-v1', { provisionsNewInstance: true }),
    ]);
    bootstrapSettlesAllButProvisioners();
    const onFirstMigrationRecorded = jest.fn();

    await new MigrationRunner().runMigrations({ onFirstMigrationRecorded });

    expect(onFirstMigrationRecorded).toHaveBeenCalledTimes(1);
  });

  it('runs a migration the bootstrap did not settle, such as one newer than the snapshot', async () => {
    const schema = migration('sqlite-initial-schema-v1');
    const newer = migration('newer-than-snapshot-v1');
    setRegistry([schema, newer]);
    bootstrap.mockImplementation((state: MigrationState) => ({
      created: true,
      settled: ['sqlite-initial-schema-v1'],
      state: { ...state, completedMigrations: [record('sqlite-initial-schema-v1')] },
    }));

    const run = await new MigrationRunner().runMigrations();

    expect(schema.run).not.toHaveBeenCalled();
    expect(newer.run).toHaveBeenCalledTimes(1);
    expect(run.success).toBe(true);
  });

  it('baselines what the bootstrap left when it has nothing to do: the database is new', async () => {
    setRegistry([
      migration('sqlite-initial-schema-v1'),
      migration('newer-data-pass-v1', { shouldRun: async () => false }),
    ]);
    bootstrap.mockImplementation((state: MigrationState) => ({
      created: true,
      settled: ['sqlite-initial-schema-v1'],
      state: { ...state, completedMigrations: [record('sqlite-initial-schema-v1')] },
    }));

    await new MigrationRunner().runMigrations();

    const baselined = (recordBaselinedMigrations as jest.Mock).mock.calls.flatMap(
      (call) => (call[1] as Array<{ id: string }>).map((b) => b.id)
    );
    expect(baselined).toEqual(['newer-data-pass-v1']);
  });

  it('runs the whole chain when asked to replay it', async () => {
    const schema = migration('sqlite-initial-schema-v1');
    setRegistry([schema]);

    const run = await new MigrationRunner().runMigrations({ replayChain: true });

    expect(bootstrap).not.toHaveBeenCalled();
    expect(schema.run).toHaveBeenCalledTimes(1);
    expect(run.createdAtCurrentSchema).toBeUndefined();
  });

  it('runs the chain when the bootstrap declines the database', async () => {
    const schema = migration('sqlite-initial-schema-v1');
    setRegistry([schema]);
    bootstrap.mockReturnValue({ created: false, reason: 'the mount-index database already has tables' });

    const run = await new MigrationRunner().runMigrations();

    expect(schema.run).toHaveBeenCalledTimes(1);
    expect(run.success).toBe(true);
    expect(run.createdAtCurrentSchema).toBeUndefined();
  });

  it('runs the chain when the bootstrap fails', async () => {
    const schema = migration('sqlite-initial-schema-v1');
    setRegistry([schema]);
    bootstrap.mockImplementation(() => {
      throw new Error('disk full');
    });

    const run = await new MigrationRunner().runMigrations();

    expect(schema.run).toHaveBeenCalledTimes(1);
    expect(run.success).toBe(true);
    expect(endMigration).toHaveBeenCalled();
  });
});

describe('the migration runner on an existing instance', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (readFreshRunVersion as jest.Mock).mockReturnValue(null);
  });

  it('does not ask the bootstrap when the database has tables', async () => {
    (isMainDatabaseEmpty as jest.Mock).mockReturnValue(false);
    setLedger([]);
    const schema = migration('sqlite-initial-schema-v1');
    setRegistry([schema]);

    await new MigrationRunner().runMigrations();

    expect(bootstrap).not.toHaveBeenCalled();
    expect(schema.run).toHaveBeenCalledTimes(1);
  });

  it('does not ask the bootstrap when the ledger has rows, even while a first run continues', async () => {
    (isMainDatabaseEmpty as jest.Mock).mockReturnValue(true);
    (readFreshRunVersion as jest.Mock).mockReturnValue('9.9.9');
    setLedger([record('sqlite-initial-schema-v1')]);
    const later = migration('later-v1');
    setRegistry([migration('sqlite-initial-schema-v1'), later]);

    await new MigrationRunner().runMigrations();

    expect(bootstrap).not.toHaveBeenCalled();
    expect(later.run).toHaveBeenCalledTimes(1);
  });
});
