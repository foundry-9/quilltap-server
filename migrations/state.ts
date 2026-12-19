/**
 * Migration State Management
 *
 * The migration ledger: which migrations have completed, kept in the main
 * database (`migrations_state`, one row per migration, and the key/value
 * table `migrations_metadata`).
 *
 * Two rules hold the ledger together (#725):
 *
 *   - **A read that fails is an error, never an empty ledger.** An empty
 *     answer would have every migration's `shouldRun` asked as if nothing had
 *     ever run. `loadMigrationState` throws, and the runner fails the start.
 *   - **A write adds rows; it never rewrites the table.** Each completed or
 *     baselined migration is one `INSERT OR REPLACE`, so a ledger held in
 *     memory that is short for any reason cannot erase rows on disk. A write
 *     that fails throws: there is no second place to record a migration.
 */

import fsSync from 'node:fs';
import path from 'node:path';
import { logger } from './lib/logger';
import { getSQLiteDatabase, executeSQLite, querySQLite } from './lib/database-utils';
import type { MigrationState, MigrationRecord, MigrationResult } from './types';

/**
 * Get the Quilltap version at runtime from package.json
 * This reads the file dynamically to avoid bundling the version at build time.
 */
function getQuilltapVersion(): string {
  try {
    const pkgPath = path.join(process.cwd(), 'package.json');
    const pkg = JSON.parse(fsSync.readFileSync(pkgPath, 'utf-8'));
    return pkg.version || 'unknown';
  } catch {
    return 'unknown';
  }
}

// SQLite table names for the ledger
const SQLITE_MIGRATIONS_TABLE = 'migrations_state';
const SQLITE_METADATA_TABLE = 'migrations_metadata';

/**
 * Ensure both ledger tables exist. Each is created on its own, so a database
 * left with one and not the other (a process killed between the two
 * statements) is completed here instead of failing every read.
 */
function ensureLedgerTables(): void {
  executeSQLite(`
    CREATE TABLE IF NOT EXISTS "${SQLITE_MIGRATIONS_TABLE}" (
      "id" TEXT PRIMARY KEY,
      "completedAt" TEXT NOT NULL,
      "quilltapVersion" TEXT NOT NULL,
      "itemsAffected" INTEGER NOT NULL DEFAULT 0,
      "message" TEXT
    )
  `);
  executeSQLite(`
    CREATE TABLE IF NOT EXISTS "${SQLITE_METADATA_TABLE}" (
      "key" TEXT PRIMARY KEY,
      "value" TEXT NOT NULL
    )
  `);
}

/**
 * Load the migration ledger. Throws when it cannot be read: the caller must
 * not carry on as if no migration had run.
 */
export async function loadMigrationState(): Promise<MigrationState> {
  try {
    ensureLedgerTables();

    const records = querySQLite<MigrationRecord>(`
      SELECT id, completedAt, quilltapVersion, itemsAffected, message
      FROM "${SQLITE_MIGRATIONS_TABLE}"
      ORDER BY completedAt ASC
    `);

    const metadataRows = querySQLite<{ key: string; value: string }>(`
      SELECT key, value FROM "${SQLITE_METADATA_TABLE}"
    `);
    const metadata = Object.fromEntries(metadataRows.map(r => [r.key, r.value]));

    logger.debug('Loaded migration ledger', {
      context: 'migrations.state.loadMigrationState',
      completed: records.length,
    });
    return {
      completedMigrations: records,
      lastChecked: metadata.lastChecked || new Date().toISOString(),
      quilltapVersion: metadata.quilltapVersion || getQuilltapVersion(),
    };
  } catch (error) {
    logger.error('Could not read the migration ledger', {
      context: 'migrations.state.loadMigrationState',
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

/**
 * Insert ledger rows and stamp the metadata on `db`. The caller supplies the
 * transaction. Rows already on disk are left alone unless one has the same id.
 */
function insertLedgerRecords(
  db: ReturnType<typeof getSQLiteDatabase>,
  records: MigrationRecord[],
  lastChecked: string,
  version: string
): void {
  const insertStmt = db.prepare(`
    INSERT OR REPLACE INTO "${SQLITE_MIGRATIONS_TABLE}" (id, completedAt, quilltapVersion, itemsAffected, message)
    VALUES (?, ?, ?, ?, ?)
  `);
  for (const record of records) {
    insertStmt.run(
      record.id,
      record.completedAt,
      record.quilltapVersion,
      record.itemsAffected,
      record.message || null
    );
  }

  const upsertMeta = db.prepare(`
    INSERT INTO "${SQLITE_METADATA_TABLE}" (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `);
  upsertMeta.run('lastChecked', lastChecked);
  upsertMeta.run('quilltapVersion', version);
}

/**
 * Add rows to the ledger and stamp the metadata, in one transaction. Rows
 * already on disk are left alone unless one has the same id.
 */
function writeLedgerRecords(records: MigrationRecord[], lastChecked: string, version: string): void {
  try {
    ensureLedgerTables();
    const db = getSQLiteDatabase();

    const write = db.transaction(() => {
      insertLedgerRecords(db, records, lastChecked, version);
    });

    write();
    logger.debug('Wrote migration ledger rows', {
      context: 'migrations.state.writeLedgerRecords',
      ids: records.map(r => r.id),
    });
  } catch (error) {
    logger.error('Could not write the migration ledger', {
      context: 'migrations.state.writeLedgerRecords',
      ids: records.map(r => r.id),
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

/** The ledger message of a migration settled because the bootstrap created the schema it leads to. */
export const CREATED_AT_CURRENT_SCHEMA_MESSAGE =
  'Settled without running: the database was created at the current schema';

/**
 * Create the main database's schema and record migrations as settled, in one
 * transaction: the bootstrap of a new instance (`migrations/bootstrap`).
 * `createSchema` runs the DDL on the connection it is given. Either the
 * tables and their ledger rows are both there afterward or neither is, so a
 * process killed partway leaves a database the next boot still sees as new.
 * Throws when the schema or the ledger could not be written.
 */
export function recordCreatedAtCurrentSchema(
  state: MigrationState,
  migrationIds: string[],
  createSchema: (db: ReturnType<typeof getSQLiteDatabase>) => void
): MigrationState {
  const now = new Date().toISOString();
  const version = getQuilltapVersion();
  const records: MigrationRecord[] = migrationIds.map((id) => ({
    id,
    completedAt: now,
    quilltapVersion: version,
    itemsAffected: 0,
    message: CREATED_AT_CURRENT_SCHEMA_MESSAGE,
  }));

  try {
    ensureLedgerTables();
    const db = getSQLiteDatabase();
    db.transaction(() => {
      createSchema(db);
      insertLedgerRecords(db, records, now, version);
    })();
    logger.debug('Created the main schema and recorded its migrations as settled', {
      context: 'migrations.state.recordCreatedAtCurrentSchema',
      settled: records.length,
    });
  } catch (error) {
    logger.error('Could not create the main schema with its ledger rows', {
      context: 'migrations.state.recordCreatedAtCurrentSchema',
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }

  return {
    ...state,
    completedMigrations: [...state.completedMigrations, ...records],
    lastChecked: now,
    quilltapVersion: version,
  };
}

/**
 * The `migrations_metadata` key that says which release's runner created this
 * database (#745). Written when a run starts on a database with no ledger
 * rows and no tables, and removed when a run finishes with nothing left over.
 * While it is there and names the running version, a later boot is still
 * settling the database's first run (see `migrations/lib/baseline.ts`).
 */
const FRESH_RUN_VERSION_KEY = 'freshRunVersion';

/**
 * The version whose runner began creating this database and has not yet
 * finished a run, or null. Throws when the ledger cannot be read.
 */
export function readFreshRunVersion(): string | null {
  ensureLedgerTables();
  const rows = querySQLite<{ value: string }>(
    `SELECT value FROM "${SQLITE_METADATA_TABLE}" WHERE key = ?`,
    [FRESH_RUN_VERSION_KEY]
  );
  return rows[0]?.value ?? null;
}

/** Record that this version's runner is creating the database. */
export function writeFreshRunVersion(version: string): void {
  ensureLedgerTables();
  executeSQLite(
    `INSERT INTO "${SQLITE_METADATA_TABLE}" (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [FRESH_RUN_VERSION_KEY, version]
  );
  logger.debug('Recorded that this release is creating the database', {
    context: 'migrations.state.writeFreshRunVersion',
    version,
  });
}

/** The database's first run is finished, or belongs to another version. */
export function clearFreshRunVersion(): void {
  ensureLedgerTables();
  executeSQLite(`DELETE FROM "${SQLITE_METADATA_TABLE}" WHERE key = ?`, [FRESH_RUN_VERSION_KEY]);
  logger.debug('Cleared the fresh-run marker', {
    context: 'migrations.state.clearFreshRunVersion',
  });
}

/**
 * Check if a migration has already been completed
 */
export function isMigrationCompleted(state: MigrationState, migrationId: string): boolean {
  return state.completedMigrations.some(m => m.id === migrationId);
}

/**
 * Record migrations as settled without running them — the runner's baseline
 * (see `migrations/lib/baseline.ts`). One ledger row per id, written in a
 * single transaction, each carrying why it was baselined.
 */
export async function recordBaselinedMigrations(
  state: MigrationState,
  baselines: Array<{ id: string; reason: string }>
): Promise<MigrationState> {
  if (baselines.length === 0) return state;

  const now = new Date().toISOString();
  const version = getQuilltapVersion();
  const records: MigrationRecord[] = baselines.map(({ id, reason }) => ({
    id,
    completedAt: now,
    quilltapVersion: version,
    itemsAffected: 0,
    message: `Baselined without running: ${reason}`,
  }));

  writeLedgerRecords(records, now, version);
  return {
    ...state,
    completedMigrations: [...state.completedMigrations, ...records],
    lastChecked: now,
    quilltapVersion: version,
  };
}

/**
 * Record a completed migration: its one ledger row.
 */
export async function recordCompletedMigration(
  state: MigrationState,
  result: MigrationResult
): Promise<MigrationState> {
  const version = getQuilltapVersion();
  const record: MigrationRecord = {
    id: result.id,
    completedAt: result.timestamp,
    quilltapVersion: version,
    itemsAffected: result.itemsAffected,
    message: result.message,
  };
  const now = new Date().toISOString();

  writeLedgerRecords([record], now, version);
  return {
    ...state,
    completedMigrations: [...state.completedMigrations.filter(m => m.id !== record.id), record],
    lastChecked: now,
    quilltapVersion: version,
  };
}

/**
 * Get the current Quilltap version
 */
export { getQuilltapVersion };
