/**
 * Database Utilities for Migrations
 *
 * SQLite database utilities for running migrations.
 */

import { logger } from './logger';

// ============================================================================
// Backend Detection
// ============================================================================

/**
 * Detect the current database backend from environment
 */
export function detectDatabaseBackend(): 'sqlite' {
  return 'sqlite';
}

/**
 * Check if the current backend is SQLite
 */
export function isSQLiteBackend(): boolean {
  return detectDatabaseBackend() === 'sqlite';
}

// ============================================================================
// SQLite Access (for migrations)
// ============================================================================

import Database, { Database as DatabaseType } from 'better-sqlite3';
import { registerTextCodecFunction } from '@/lib/database/backends/sqlite/text-codec-function';
import { applyJournalMode } from '@/lib/database/backends/sqlite/journal-mode';
import { openOrCreateMountIndexFile } from '@/lib/database/backends/sqlite/mount-index-file';
import fs from 'fs';
import {
  getSQLiteDatabasePath,
  getDataDir,
  getInstanceLockPath,
  getMountIndexDatabasePath,
  getLLMLogsDatabasePath,
} from '../../lib/paths';
import { acquireInstanceLockOrReport } from '../../lib/startup/instance-lock-conflict';

let sqliteDb: DatabaseType | null = null;

/**
 * Ensure the SQLite data directory exists
 *
 * Uses centralized path resolution from lib/paths.ts
 */
export function ensureSQLiteDataDir(): void {
  const dataDir = getDataDir();

  if (!fs.existsSync(dataDir)) {
    logger.info('Creating SQLite data directory', { path: dataDir });
    fs.mkdirSync(dataDir, { recursive: true });
  }
}

/**
 * Get SQLite database instance for migrations
 *
 * Acquires the instance lock before opening, exactly as the repository-layer
 * backend does (`lib/database/backends/sqlite/backend.ts`). Migrations are the
 * heaviest writers in the codebase — they rewrite whole tables — so letting
 * them open the database while another process holds the lock is the precise
 * WAL-corruption scenario the lock exists to prevent. Acquisition is
 * re-entrant for the same PID, so the backend connecting later in startup
 * simply re-claims the lock this call already took.
 *
 * The lock is deliberately NOT released by `closeSQLite()`: in the server the
 * migration runner closes its connection and the process keeps running under
 * the same lock. Release happens in the process teardown
 * (`lib/process-lifecycle.ts`): start-up's provisional one, which also closes
 * this connection (`lib/startup/startup-teardown.ts`), until the backend
 * connects and registers its own; a process that dies without releasing
 * leaves a same-host lock that the next acquisition reaps as stale.
 *
 * A refusal is reported like the backend's (`acquireInstanceLockOrReport`), so
 * it reaches the lock-conflict screen. Start-up normally claims the lock
 * before this runs (`claimInstanceLockForStartup`), and this re-claims it.
 */
export function getSQLiteDatabase(): DatabaseType {
  if (sqliteDb) {
    return sqliteDb;
  }

  ensureSQLiteDataDir();

  // A refusal is logged (with the holder only when there is one) and recorded
  // for the lock-conflict screen, as the backend's is.
  acquireInstanceLockOrReport(getInstanceLockPath(), 'run migrations');

  const dbPath = getSQLiteDatabasePath();
  logger.debug('Opening main database for migration', {
    context: 'migrations.database-utils',
    dbPath,
  });
  sqliteDb = openEncryptedSqlite(dbPath, { foreignKeys: true });
  return sqliteDb;
}

// ============================================================================
// Encrypted sidecar databases (mount-index, llm-logs)
// ============================================================================

export interface OpenEncryptedSqliteOptions {
  /** Enable `PRAGMA foreign_keys = ON` (the main database always does). */
  foreignKeys?: boolean;
}

/**
 * Open a SQLCipher-encrypted database file for a migration:
 * `ENCRYPTION_MASTER_PEPPER` as the key (first, as SQLCipher requires), the
 * `qt_text()` function, the configured journal mode (`applyJournalMode`:
 * `truncate` unless SQLITE_WAL_MODE=true, as the server's connections use),
 * and a 5 s busy timeout. A connection that fails mid-setup is closed before
 * the error propagates, so a retry starts from nothing.
 *
 * Takes no instance lock of its own: the sidecar databases live beside the
 * main one, under the lock `getSQLiteDatabase()` already holds for the process.
 *
 * Makes a file that is not there. The mount index is not opened with this but
 * with `openMountIndexDbIfPresent()` or `openOrCreateMountIndexDb()`.
 */
export function openEncryptedSqlite(
  dbPath: string,
  opts: OpenEncryptedSqliteOptions = {}
): DatabaseType {
  return prepareMigrationConnection(new Database(dbPath), opts);
}

/** Key and configure a connection just opened; closed again when that fails. */
function prepareMigrationConnection(db: DatabaseType, opts: OpenEncryptedSqliteOptions): DatabaseType {
  try {
    // SQLCipher key MUST be the first pragma before any other operations.
    const sqlcipherKey = process.env.ENCRYPTION_MASTER_PEPPER;
    if (sqlcipherKey) {
      const keyHex = Buffer.from(sqlcipherKey, 'base64').toString('hex');
      db.pragma(`key = "x'${keyHex}'"`);
    }
    // Compressed text columns are BLOBs; a migration that reads or measures
    // one needs qt_text() exactly as the runtime clients do.
    registerTextCodecFunction(db);
    // The configured mode, as the server's own connections use (#419). Journal
    // mode is stored in the file, so a migration that asked for WAL here put
    // every database into WAL at each boot, the heaviest writes included.
    applyJournalMode(db);
    if (opts.foreignKeys) {
      db.pragma('foreign_keys = ON');
    }
    db.pragma('busy_timeout = 5000');
    return db;
  } catch (error) {
    // Close the partially-initialized connection so retries start fresh
    try { db.close(); } catch { /* ignore close errors */ }
    throw error;
  }
}

/**
 * Open the mount-index database, or return null when the file does not exist
 * yet (a new instance, or one from before there was a mount index, so there is
 * nothing to migrate). The caller owns the connection and closes it.
 */
export function openMountIndexDbIfPresent(
  opts: OpenEncryptedSqliteOptions = {}
): DatabaseType | null {
  const dbPath = getMountIndexDatabasePath();
  if (!fs.existsSync(dbPath)) return null;
  logger.debug('Opening mount-index database for migration', {
    context: 'migrations.database-utils',
    dbPath,
  });
  return prepareMigrationConnection(new Database(dbPath, { fileMustExist: true }), opts);
}

/**
 * Open the mount index, made first when it is not there and the main database
 * names no store in it (`openOrCreateMountIndexFile`): for the bootstrap and
 * the migrations that give an instance its first stores. The caller owns the
 * connection and closes it.
 *
 * @throws MountIndexMissingError when the file is missing and should not be
 */
export function openOrCreateMountIndexDb(opts: OpenEncryptedSqliteOptions = {}): DatabaseType {
  const dbPath = getMountIndexDatabasePath();
  ensureSQLiteDataDir();
  logger.debug('Opening mount-index database for migration, to be made if it is new', {
    context: 'migrations.database-utils',
    dbPath,
  });
  return prepareMigrationConnection(openOrCreateMountIndexFile(dbPath, getSQLiteDatabase()), opts);
}

/**
 * Open the LLM-logs database, or return null when the file does not exist yet
 * (created from the Zod-derived DDL on first access). The caller owns the
 * connection and closes it.
 */
export function openLlmLogsDbIfPresent(
  opts: OpenEncryptedSqliteOptions = {}
): DatabaseType | null {
  const dbPath = getLLMLogsDatabasePath();
  if (!fs.existsSync(dbPath)) return null;
  logger.debug('Opening LLM-logs database for migration', {
    context: 'migrations.database-utils',
    dbPath,
  });
  return openEncryptedSqlite(dbPath, opts);
}

/**
 * Close the SQLite database connection
 */
export function closeSQLite(): void {
  if (sqliteDb) {
    try {
      sqliteDb.close();
    } catch (error) {
      logger.warn('Error closing SQLite connection', {
        context: 'migrations.database-utils',
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      sqliteDb = null;
    }
  }
}

/**
 * Test SQLite connection
 */
export function testSQLiteConnection(): {
  success: boolean;
  message: string;
  latencyMs?: number;
} {
  const startTime = Date.now();

  try {
    const db = getSQLiteDatabase();
    db.prepare('SELECT 1').get();

    const latencyMs = Date.now() - startTime;

    return {
      success: true,
      message: `Successfully connected to SQLite (${latencyMs}ms)`,
      latencyMs,
    };
  } catch (error) {
    const latencyMs = Date.now() - startTime;
    const errorMessage = error instanceof Error ? error.message : String(error);

    return {
      success: false,
      message: `SQLite connection failed: ${errorMessage}`,
      latencyMs,
    };
  }
}

// ============================================================================
// Backend-Agnostic Operations
// ============================================================================

/**
 * Close all database connections
 */
export async function closeDatabase(): Promise<void> {
  // Only SQLite is supported
  closeSQLite();
}

/**
 * Wait for the database to be ready
 */
export async function waitForDatabaseReady(
  maxRetries: number = 10,
  retryDelayMs: number = 1000
): Promise<boolean> {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const db = getSQLiteDatabase();
      db.prepare('SELECT 1').get();
      return true;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.warn(`sqlite connection attempt ${attempt}/${maxRetries} failed`, {
        context: 'migrations.database-utils',
        attempt,
        maxRetries,
        error: errorMessage,
      });
      if (attempt < maxRetries) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      }
    }
  }

  logger.error('sqlite not accessible after retries', {
    context: 'migrations.database-utils',
    maxRetries,
  });
  return false;
}

// ============================================================================
// SQLite Table Operations (for migrations)
// ============================================================================

/** Whether `table` exists on an explicit connection (main or sidecar). */
export function tableExists(db: DatabaseType, table: string): boolean {
  const result = db.prepare(`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name = ?
  `).get(table) as { name: string } | undefined;

  return !!result;
}

/** Whether `table` has a column named `column`, on an explicit connection. */
export function columnExists(db: DatabaseType, table: string, column: string): boolean {
  const cols = db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>;
  return cols.some((col) => col.name === column);
}

/** The migration ledger's own tables: bookkeeping, not data. */
export const MIGRATION_LEDGER_TABLES: ReadonlySet<string> = new Set(['migrations_state', 'migrations_metadata']);

/**
 * Whether the main database holds no table but the migration ledger's — a
 * database being created by this boot, before any migration has run.
 */
export function isMainDatabaseEmpty(): boolean {
  assertSQLiteBackend('isMainDatabaseEmpty');
  const rows = getSQLiteDatabase().prepare(`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
  `).all() as Array<{ name: string }>;
  return rows.every((row) => MIGRATION_LEDGER_TABLES.has(row.name));
}

/**
 * Check if a table exists in SQLite
 */
export function sqliteTableExists(tableName: string): boolean {
  assertSQLiteBackend('sqliteTableExists');
  return tableExists(getSQLiteDatabase(), tableName);
}

/**
 * Check if a column exists on a main-database table
 */
export function sqliteColumnExists(tableName: string, columnName: string): boolean {
  assertSQLiteBackend('sqliteColumnExists');
  return columnExists(getSQLiteDatabase(), tableName, columnName);
}

/**
 * `ALTER TABLE … ADD COLUMN` on the main database, only when the column is not
 * already there. `ddl` is everything after the column name (`TEXT DEFAULT
 * NULL`, `INTEGER DEFAULT 1`, …). Returns true when a column was added, so a
 * migration can count what it changed and log accordingly. The table must
 * exist — callers gate on `sqliteTableExists` first, as `shouldRun` does.
 */
export function addColumnIfMissing(tableName: string, columnName: string, ddl: string): boolean {
  assertSQLiteBackend('addColumnIfMissing');
  const db = getSQLiteDatabase();
  if (columnExists(db, tableName, columnName)) {
    return false;
  }
  logger.debug('Adding column', {
    context: 'migrations.database-utils',
    table: tableName,
    column: columnName,
  });
  db.exec(`ALTER TABLE "${tableName}" ADD COLUMN "${columnName}" ${ddl}`);
  return true;
}

/**
 * Get column info for a SQLite table
 */
export function getSQLiteTableColumns(tableName: string): Array<{
  name: string;
  type: string;
  notnull: boolean;
  dflt_value: unknown;
  pk: boolean;
}> {
  assertSQLiteBackend('getSQLiteTableColumns');

  const db = getSQLiteDatabase();
  return db.prepare(`PRAGMA table_info("${tableName}")`).all() as Array<{
    name: string;
    type: string;
    notnull: boolean;
    dflt_value: unknown;
    pk: boolean;
  }>;
}

/**
 * Execute a SQL statement on SQLite
 */
export function executeSQLite(sql: string, params: unknown[] = []): void {
  assertSQLiteBackend('executeSQLite');

  const db = getSQLiteDatabase();
  db.prepare(sql).run(...params);
}

/**
 * Query SQLite and return results
 */
export function querySQLite<T = unknown>(sql: string, params: unknown[] = []): T[] {
  assertSQLiteBackend('querySQLite');

  const db = getSQLiteDatabase();
  return db.prepare(sql).all(...params) as T[];
}

function assertSQLiteBackend(caller: string): void {
  if (!isSQLiteBackend()) {
    throw new Error(`${caller} can only be called with SQLite backend`);
  }
}
