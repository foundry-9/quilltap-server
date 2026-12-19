/**
 * A new instance created at the current schema is the instance the migration
 * chain builds (#712).
 *
 * The bootstrap (`migrations/bootstrap`) creates a new instance's three
 * databases from a committed snapshot and settles the migrations without
 * running them. This suite builds one instance that way and another by
 * running every migration from `sqlite-initial-schema-v1`, then compares, for
 * the main, mount-index and LLM-logs databases: every `sqlite_master` row
 * (tables, indexes, triggers, the full-text tables) with its stored
 * statement, every table's columns, `user_version`, the rows the two builds
 * leave behind, and the ledger. Any difference fails.
 *
 * It is also the snapshot's generator: with `UPDATE_SCHEMA_BOOTSTRAP=1`
 * (`npm run build:schema-bootstrap`) it writes the chain-built schema to
 * `migrations/bootstrap/current-schema.generated.json` instead of comparing.
 * A schema change (a migration, an index a repository adds on first use)
 * fails here until that has been run.
 *
 * A third instance starts from what an interrupted bootstrap leaves: the
 * mount-index and LLM-logs databases created at the current schema, the main
 * database still empty. The bootstrap declines it, and the chain must build
 * the same instance.
 */

// --- Mocks (hoisted). The block a real-instance suite copies; see
// __tests__/helpers/real-instance.ts.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));
jest.unmock('@/lib/database/manager');
jest.unmock('@/lib/repositories/factory');
jest.unmock('@/lib/plugins/provider-validation');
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
jest.mock('@/lib/database/backends/sqlite/protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/protection'),
  startPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/llm-logs-protection'),
  startLLMLogsPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/mount-index-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/mount-index-protection'),
  startMountIndexPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/instance-lock', () => ({
  acquireInstanceLock: jest.fn(),
  releaseActiveInstanceLock: jest.fn(),
  releaseInstanceLock: jest.fn(),
  startLockHeartbeat: jest.fn(),
  stopLockHeartbeat: jest.fn(),
  registerInstanceLockShutdownHandler: jest.fn(),
  InstanceLockError: class InstanceLockError extends Error {},
}));

import fs from 'fs';
import path from 'path';
import type { Database as DatabaseType } from 'better-sqlite3';
import { startRealInstance } from '../../helpers/real-instance';
import { getLLMLogsDatabasePath, getMountIndexDatabasePath, getSQLiteDatabasePath } from '@/lib/paths';
import {
  CURRENT_SCHEMA,
  MAIN_SNAPSHOT_EXCLUDED_TABLES,
  createInstanceAtCurrentSchema,
  type BootstrapOutcome,
} from '@/migrations/bootstrap';
import {
  applySchema,
  describeSchema,
  readSchema,
  type InstanceDatabase,
  type SchemaSnapshot,
} from '@/migrations/bootstrap/schema-snapshot';
import { ensureSQLiteDataDir, openEncryptedSqlite } from '@/migrations/lib/database-utils';
import { migrations } from '@/migrations/scripts';
import { CREATED_AT_CURRENT_SCHEMA_MESSAGE } from '@/migrations/state';
import type { MigrationRunResult } from '@/migrations/types';

const UPDATE = process.env.UPDATE_SCHEMA_BOOTSTRAP === '1';
const SNAPSHOT_FILE = path.join(process.cwd(), 'migrations', 'bootstrap', 'current-schema.generated.json');
const REGENERATE = 'run `npm run build:schema-bootstrap` and commit the result';

const DATABASES: Array<{ key: InstanceDatabase; label: string; file: () => string }> = [
  { key: 'main', label: 'main', file: getSQLiteDatabasePath },
  { key: 'mountIndex', label: 'mount-index', file: getMountIndexDatabasePath },
  { key: 'llmLogs', label: 'llm-logs', file: getLLMLogsDatabasePath },
];

const LEDGER_TABLES = new Set(['migrations_state', 'migrations_metadata']);

/** What one build of an instance left, in a form two builds can be compared by. */
interface Picture {
  /** Every schema object and column of the three databases. */
  schema: string[];
  /** Every row outside the ledger, with ids and times blanked. */
  rows: string[];
  /** The ledger: id and message of each recorded migration. */
  ledger: Array<{ id: string; message: string; quilltapVersion: string }>;
  /** The three schemas as the snapshot stores them. */
  snapshot: SchemaSnapshot;
}

function eachDatabase<T>(read: (db: DatabaseType, entry: (typeof DATABASES)[number]) => T): T[] {
  return DATABASES.map((entry) => {
    const db = openEncryptedSqlite(entry.file());
    try {
      return read(db, entry);
    } finally {
      db.close();
    }
  });
}

/** A row with what differs between any two builds (new ids, the clock) blanked. */
function comparableRow(row: unknown): string {
  return JSON.stringify(row, (_key, value) => (Buffer.isBuffer(value) ? value.toString('hex') : value))
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>')
    .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g, '<time>');
}

function takePicture(): Picture {
  const schema = eachDatabase((db, { label }) => describeSchema(db, label)).flat();

  const rows = eachDatabase((db, { label }) => {
    const lines: string[] = [];
    const tables = readSchema(db, LEDGER_TABLES).objects.filter(
      (object) => object.type === 'table' && !/^CREATE\s+VIRTUAL/i.test(object.sql),
    );
    for (const table of tables) {
      for (const row of db.prepare(`SELECT * FROM "${table.name}"`).all()) {
        lines.push(`${label} ${table.name} ${comparableRow(row)}`);
      }
    }
    return lines;
  })
    .flat()
    .sort();

  const main = openEncryptedSqlite(getSQLiteDatabasePath());
  let ledger: Picture['ledger'];
  try {
    ledger = main
      .prepare(`SELECT id, message, quilltapVersion FROM migrations_state ORDER BY id`)
      .all() as Picture['ledger'];
  } finally {
    main.close();
  }

  const [mainSchema, mountIndexSchema, llmLogsSchema] = eachDatabase((db, { key }) =>
    readSchema(db, key === 'main' ? MAIN_SNAPSHOT_EXCLUDED_TABLES : new Set()),
  );
  return {
    schema,
    rows,
    ledger,
    snapshot: {
      migrationIds: migrations.map((migration) => migration.id),
      databases: { main: mainSchema, mountIndex: mountIndexSchema, llmLogs: llmLogsSchema },
    },
  };
}

const PROVISIONERS = migrations.filter((migration) => migration.provisionsNewInstance).map((m) => m.id);

/**
 * What a bootstrap stopped before the main database leaves: the mount index
 * and the LLM logs at the current schema, each committed, and no main tables.
 */
function leaveInterruptedBootstrap(): void {
  ensureSQLiteDataDir();
  for (const [file, schema] of [
    [getMountIndexDatabasePath(), CURRENT_SCHEMA.databases.mountIndex],
    [getLLMLogsDatabasePath(), CURRENT_SCHEMA.databases.llmLogs],
  ] as const) {
    const db = openEncryptedSqlite(file);
    try {
      db.transaction(() => applySchema(db, schema))();
    } finally {
      db.close();
    }
  }
}

/** A repository's `idx_<table>_createdAt`, which it creates on first use, not in a migration. */
const CREATED_AT_INDEX = /^\S+ index idx_\w+_createdAt on /;

describe('a new instance created at the current schema', () => {
  /** Built by every migration from the 2.8 schema, then every repository touched. */
  let chain: Picture;
  /** Built by the bootstrap, as the migration runner left it. */
  let created: Picture;
  /** The same instance once every repository has been touched. */
  let createdAndUsed: Picture;
  let createdRun: MigrationRunResult;
  /** Built by the chain over the siblings an interrupted bootstrap left. */
  let resumed: Picture;
  let resumedAndUsed: Picture;
  let resumedRun: MigrationRunResult;
  let resumedDecline: BootstrapOutcome;

  beforeAll(async () => {
    const chainInstance = await startRealInstance('bootstrap-drift-chain', { replayChain: true });
    try {
      chain = takePicture();
    } finally {
      await chainInstance.stop();
    }
    if (UPDATE) return;

    const createdInstance = await startRealInstance('bootstrap-drift-created', {
      afterMigrations: (_baseDir, result) => {
        createdRun = result;
        created = takePicture();
      },
    });
    try {
      createdAndUsed = takePicture();
    } finally {
      await createdInstance.stop();
    }

    const resumedInstance = await startRealInstance('bootstrap-drift-resumed', {
      beforeMigrations: () => {
        leaveInterruptedBootstrap();
        // What the bootstrap answers in that state; declining changes nothing.
        resumedDecline = createInstanceAtCurrentSchema(
          { completedMigrations: [], lastChecked: new Date().toISOString(), quilltapVersion: 'test' },
          migrations,
        );
      },
      afterMigrations: (_baseDir, result) => {
        resumedRun = result;
        resumed = takePicture();
      },
    });
    try {
      resumedAndUsed = takePicture();
    } finally {
      await resumedInstance.stop();
    }
  }, 720_000);

  if (UPDATE) {
    it('writes the snapshot of the schema the migration chain leaves', () => {
      fs.writeFileSync(SNAPSHOT_FILE, `${JSON.stringify(chain.snapshot, null, 2)}\n`, 'utf8');
      expect(chain.snapshot.databases.main.objects.length).toBeGreaterThan(0);
    });
    return;
  }

  it(`is created from a snapshot that is current (if not: ${REGENERATE})`, () => {
    expect(CURRENT_SCHEMA).toEqual(chain.snapshot);
  });

  it('is created without replaying the migration chain', () => {
    expect(createdRun.success).toBe(true);
    // Only the migrations that provision a new instance run.
    expect(createdRun.results.map((result) => result.id).sort()).toEqual([...PROVISIONERS].sort());
    expect(PROVISIONERS.length).toBeGreaterThan(0);
    expect(createdRun.createdAtCurrentSchema).toHaveLength(migrations.length - PROVISIONERS.length);
    expect(createdRun.deferred).toBeUndefined();
    expect(createdRun.unanswered).toBeUndefined();
  });

  it(`has the schema the chain leaves, in all three databases (if not: ${REGENERATE})`, () => {
    expect(created.schema).toEqual(chain.schema);
  });

  it('gains nothing more when the repositories are first used', () => {
    expect(createdAndUsed.schema).toEqual(chain.schema);
  });

  it('holds the rows the chain leaves: the provisioned document stores and their settings', () => {
    expect(chain.rows.length).toBeGreaterThan(0);
    expect(created.rows).toEqual(chain.rows);
    expect(createdAndUsed.rows).toEqual(chain.rows);
  });

  it('records every migration, each as settled at creation unless it ran', () => {
    expect(created.ledger.map((row) => row.id)).toEqual(chain.ledger.map((row) => row.id));
    const settledUnrun = created.ledger.filter((row) => row.message === CREATED_AT_CURRENT_SCHEMA_MESSAGE);
    expect(settledUnrun).toHaveLength(migrations.length - PROVISIONERS.length);
    // One release created the database: the birth release the baseline reads.
    expect(new Set(created.ledger.map((row) => row.quilltapVersion)).size).toBe(1);
  });

  describe('after a bootstrap interrupted before the main database', () => {
    it('is not bootstrapped again: the mount index already has tables', () => {
      expect(resumedDecline).toEqual({ created: false, reason: 'the mount-index database already has tables' });
      expect(resumedRun.createdAtCurrentSchema ?? []).toHaveLength(0);
    });

    it('is built by the chain, with nothing failed, deferred or unanswered', () => {
      expect(resumedRun.success).toBe(true);
      expect(resumedRun.results.filter((result) => !result.success)).toEqual([]);
      expect(resumedRun.deferred).toBeUndefined();
      expect(resumedRun.unanswered).toBeUndefined();
    });

    it('lacks only the createdAt indexes the repositories add on first use, right after the migrations', () => {
      const missing = chain.schema.filter((line) => !resumed.schema.includes(line));
      const extra = resumed.schema.filter((line) => !chain.schema.includes(line));
      expect(extra).toEqual([]);
      expect(missing.filter((line) => !CREATED_AT_INDEX.test(line))).toEqual([]);
    });

    it('has the schema and rows the chain leaves once used', () => {
      expect(resumedAndUsed.schema).toEqual(chain.schema);
      expect(resumedAndUsed.rows).toEqual(chain.rows);
    });

    it('records every migration', () => {
      expect(resumed.ledger.map((row) => row.id)).toEqual(chain.ledger.map((row) => row.id));
    });
  });
});
