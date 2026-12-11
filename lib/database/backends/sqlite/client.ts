/**
 * SQLite Client Module
 *
 * Provides a singleton better-sqlite3 database connection with
 * proper configuration for WAL mode, foreign keys, and other pragmas.
 *
 * Opening and closing only. When the process stops, and in what order the
 * databases close, is `SQLiteBackend`'s teardown run by the process lifecycle
 * (`lib/process-lifecycle.ts`), not anything here.
 */

import Database, { Database as DatabaseType } from 'better-sqlite3';
import { SQLiteConfig } from '../../config';
import { logger } from '@/lib/logger';
import { MAIN_DATABASE_CONNECTION, prepareConnection } from './prepare-connection';
import { applyJournalMode } from './journal-mode';
import { stopPeriodicCheckpoints, runShutdownCheckpoint } from './protection';
import { closeReadonlyQueryClients } from './readonly-query-client';
import { isJobChild } from '@/lib/process/runtime';

// ============================================================================
// Singleton State
// ============================================================================

// HMR- and dual-bundle-safe singleton state. Module-local `let`s lose their
// values when Turbopack/HMR reloads this file — and worse, when the same
// source compiles into more than one server bundle (e.g. instrumentation
// vs. API routes vs. the background-job dispatcher chunk), each bundle
// gets its own module-locals. The dispatcher's `getRawDatabase()` call site
// would then see `null` even though another bundle's instance had opened
// the connection. Stashing on `globalThis` keeps a single shared handle
// across reloads and bundles, matching the pattern in
// `sibling-database.ts` (the mount index and LLM logs handles) and `manager.ts`.
declare global {
  var __quilltapMainDatabase: DatabaseType | undefined;
  var __quilltapMainDatabaseInitialized: boolean | undefined;
}

function getDb(): DatabaseType | null {
  return globalThis.__quilltapMainDatabase ?? null;
}
function setDb(db: DatabaseType | null): void {
  globalThis.__quilltapMainDatabase = db ?? undefined;
}
function getInitFlag(): boolean {
  return globalThis.__quilltapMainDatabaseInitialized ?? false;
}
function setInitFlag(v: boolean): void {
  globalThis.__quilltapMainDatabaseInitialized = v;
}

// ============================================================================
// Client Management
// ============================================================================

/**
 * Initialize and return the SQLite database connection
 *
 * Inside the forked job-runner child (`QUILLTAP_JOB_CHILD === '1'`) this
 * delegates to `getReadonlyChildSQLiteClient`, which opens the same
 * SQLCipher database in readonly mode and skips WAL/journal/instance-lock
 * configuration. The child reads freely; all writes are batched and shipped
 * back to the parent via IPC for the parent to apply on its RW connection.
 */
export function getSQLiteClient(config: SQLiteConfig): DatabaseType {
  const existing = getDb();
  if (existing && getInitFlag()) {
    return existing;
  }

  if (isJobChild()) {
    // Lazy require to keep this import out of the parent's startup graph.
    const { getReadonlyChildSQLiteClient } = require('./child-client') as
      typeof import('./child-client');
    const child = getReadonlyChildSQLiteClient(config);
    setDb(child);
    setInitFlag(true);
    return child;
  }

  logger.info('Initializing SQLite database connection', {
    path: config.path,
    walMode: config.walMode,
  });

  try {
    // Create or open the database
    const db = new Database(config.path);

    try {
      // Key, SQL functions and the verify probe, in the one order that works;
      // a wrong key fails here as `file is not a database`.
      prepareConnection(db, MAIN_DATABASE_CONNECTION);

      // Configure pragmas (the journal-mode step can throw SQLITE_BUSY)
      configurePragmas(db, config);
    } catch (setupError) {
      // The handle is not ours to keep: setDb has not run, so nothing else
      // would ever close it.
      closeAfterFailedSetup(db, config.path);
      throw setupError;
    }

    setDb(db);
    setInitFlag(true);

    logger.info('SQLite database connection established', {
      path: config.path,
    });
    logDriverVersions(db);

    return db;
  } catch (error) {
    logger.error('Failed to initialize SQLite database', {
      path: config.path,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

/**
 * Close a main-database handle whose set-up failed after it was opened.
 * Never throws, so the caller rethrows the set-up error, not a close error.
 */
function closeAfterFailedSetup(db: DatabaseType, dbPath: string): void {
  try {
    db.close();
    logger.debug('Closed the main database handle after a failed set-up', { path: dbPath });
  } catch (closeError) {
    logger.debug('Could not close the main database handle after a failed set-up', {
      path: dbPath,
      error: closeError instanceof Error ? closeError.message : String(closeError),
    });
  }
}

/**
 * Log which SQLCipher driver and SQLite actually ran. The Electron shell may
 * inject a driver other than the one package.json declares, so this line is
 * how a support thread learns which binary was loaded. Parent process only.
 */
function logDriverVersions(db: DatabaseType): void {
  try {
    const driverVersion = (require('better-sqlite3/package.json') as { version?: string }).version;
    const row = db.prepare('select sqlite_version() as v').get() as { v?: string } | undefined;
    logger.info('SQLCipher driver loaded', {
      driverVersion: driverVersion ?? 'unknown',
      sqliteVersion: row?.v ?? 'unknown',
    });
  } catch (error) {
    logger.debug('Could not read SQLCipher driver versions', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Apply the main database's foreign-key setting to a connection: `ON`, or an
 * explicit `OFF` when `SQLITE_FOREIGN_KEYS=false`. Issuing nothing is not
 * "off": the driver is built with `SQLITE_DEFAULT_FOREIGN_KEYS=1`, so a
 * connection that is never told enforces foreign keys all the same (#406).
 *
 * The main database's rule only, shared by this client and the job child's
 * read-only one (`child-client.ts`). The sibling databases keep their own in
 * `sibling-client.ts`.
 */
export function applyMainForeignKeySetting(db: DatabaseType, config: SQLiteConfig): void {
  const value = config.foreignKeys ? 'ON' : 'OFF';
  db.pragma(`foreign_keys = ${value}`);
  logger.debug('Main database foreign_keys pragma issued', { path: config.path, value });
}

/**
 * Configure SQLite pragmas for optimal performance
 */
function configurePragmas(db: DatabaseType, config: SQLiteConfig): void {
  applyMainForeignKeySetting(db, config);
  if (!config.foreignKeys) {
    logger.warn('Foreign-key enforcement is OFF for the main database (SQLITE_FOREIGN_KEYS=false); use for diagnostics only', {
      path: config.path,
    });
  }

  // Set journal mode. Defaults to a single-file mode (truncate) for safety
  // on cloud-synced data directories; WAL is opt-in via SQLITE_WAL_MODE=true.
  // SQLite automatically checkpoints any pre-existing WAL into the main
  // database file when transitioning out of WAL mode, so this is safe to
  // apply unconditionally to existing databases on upgrade.
  applyJournalMode(db, config);

  // Set synchronous mode
  db.pragma(`synchronous = ${config.synchronous}`);

  // Set busy timeout
  db.pragma(`busy_timeout = ${config.busyTimeout}`);

  // Set cache size
  db.pragma(`cache_size = ${config.cacheSize}`);

  // Enable memory-mapped I/O for better performance (256MB)
  db.pragma('mmap_size = 268435456');

  // Optimize temp store
  db.pragma('temp_store = MEMORY');
}

/**
 * Close the SQLite database connection
 *
 * Stops periodic checkpoints, runs a TRUNCATE checkpoint to fully merge
 * the WAL into the main database file, then optimizes and closes. A
 * read-only connection (the job child's) skips the checkpoint and the
 * optimize, which it may not run.
 *
 * Never throws, like the sibling databases' close: a failure is logged and
 * the handle is let go of all the same, so whatever a shutdown runs after
 * this — releasing the instance lock — still runs (#411).
 *
 * @returns false when the close failed: the handle is let go of but may still
 *   be open on the file, so a caller about to replace the file must not.
 *   True when it closed, or nothing was open.
 */
export function closeSQLiteClient(): boolean {
  closeReadonlyQueryClients();
  const db = getDb();
  if (!db) {
    return true;
  }

  try {
    logger.info('Closing SQLite database connection');

    // Stop periodic checkpoints first
    stopPeriodicCheckpoints();

    if (db.readonly) {
      logger.debug('Read-only main database connection: no shutdown checkpoint or optimize');
    } else {
      // Run a TRUNCATE checkpoint to merge WAL into main DB (never throws)
      runShutdownCheckpoint(db);

      // Optimize before closing
      try {
        db.pragma('optimize');
      } catch (error) {
        logger.debug('PRAGMA optimize failed while closing the main database', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    db.close();
    logger.info('SQLite database connection closed');
    return true;
  } catch (error) {
    logger.error('Error closing SQLite connection', {
      error: error instanceof Error ? error.message : String(error),
    });
    // Never throw — shutdown must proceed
    return false;
  } finally {
    setDb(null);
    setInitFlag(false);
  }
}

/**
 * Check if the database is connected and healthy
 */
export function isSQLiteConnected(): boolean {
  const db = getDb();
  if (!db || !getInitFlag()) {
    return false;
  }

  try {
    // Simple query to verify connection
    db.prepare('SELECT 1').get();
    return true;
  } catch {
    return false;
  }
}

/**
 * Run a checkpoint on the WAL file
 */
export function runCheckpoint(mode: 'PASSIVE' | 'FULL' | 'RESTART' | 'TRUNCATE' = 'PASSIVE'): void {
  const db = getDb();
  if (!db || !getInitFlag()) {
    return;
  }

  try {
    db.pragma(`wal_checkpoint(${mode})`);
  } catch (error) {
    logger.error('Error running WAL checkpoint', {
      mode,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Get database statistics
 */
export function getDatabaseStats(): { pageCount: number; pageSize: number; freelist: number } | null {
  const db = getDb();
  if (!db || !getInitFlag()) {
    return null;
  }

  try {
    const pageCount = db.pragma('page_count', { simple: true }) as number;
    const pageSize = db.pragma('page_size', { simple: true }) as number;
    const freelist = db.pragma('freelist_count', { simple: true }) as number;

    return { pageCount, pageSize, freelist };
  } catch {
    return null;
  }
}

/**
 * Vacuum the database to reclaim space
 */
export function vacuumDatabase(): void {
  const db = getDb();
  if (!db || !getInitFlag()) {
    return;
  }

  try {
    logger.info('Running VACUUM on SQLite database');
    db.exec('VACUUM');
    logger.info('VACUUM completed');
  } catch (error) {
    logger.error('Error running VACUUM', {
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

// ============================================================================
// Raw Database Access
// ============================================================================

/**
 * Get the raw better-sqlite3 database instance.
 *
 * Returns the singleton database handle, or null if not initialized.
 * Intended for use by protection and backup modules that need direct
 * database access (e.g., for PRAGMA calls or .backup()).
 */
export function getRawDatabase(): DatabaseType | null {
  const db = getDb();
  return db && getInitFlag() ? db : null;
}

// ============================================================================
// Transaction Support
// ============================================================================

/**
 * Execute a function within a transaction
 */
export function withTransaction<T>(fn: () => T): T {
  const db = getDb();
  if (!db || !getInitFlag()) {
    throw new Error('SQLite database not initialized');
  }

  const transaction = db.transaction(fn);
  return transaction();
}

/**
 * Execute a function within an immediate transaction (write lock)
 */
export function withImmediateTransaction<T>(fn: () => T): T {
  const db = getDb();
  if (!db || !getInitFlag()) {
    throw new Error('SQLite database not initialized');
  }

  const transaction = db.transaction(fn);
  return transaction.immediate();
}

/**
 * Execute a function within an exclusive transaction (full lock)
 */
export function withExclusiveTransaction<T>(fn: () => T): T {
  const db = getDb();
  if (!db || !getInitFlag()) {
    throw new Error('SQLite database not initialized');
  }

  const transaction = db.transaction(fn);
  return transaction.exclusive();
}
