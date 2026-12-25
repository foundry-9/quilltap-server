/**
 * Readonly SQLite Client for the forked job-runner child
 *
 * The background-jobs child process opens its own SQLCipher connection in
 * `readonly: true` mode. The parent process is the only writer; the child
 * reads freely without contending for the WAL/lock and ships write payloads
 * back via IPC for the parent to apply in a single transaction.
 *
 * Differences from the parent client (`./client.ts`):
 *   - opened with `{ readonly: true }`
 *   - skips journal-mode and WAL pragmas (read-only sessions don't write the
 *     journal anyway, and changing the journal mode requires a write lock)
 *   - does not start the instance-lock heartbeat or the process's stop
 *     handlers (`acquireInstanceLock` / `installProcessLifecycleHandlers` are
 *     guarded by `QUILLTAP_JOB_CHILD === '1'` and become no-ops in this
 *     process), and `SQLiteBackend.connect()` runs none of the parent's upkeep
 *     here (integrity checks, checkpoints, backups)
 *   - takes the SQLCipher key from `ENCRYPTION_MASTER_PEPPER`, which the
 *     parent writes into env before forking
 */

import Database, { Database as DatabaseType } from 'better-sqlite3';
import { SQLiteConfig } from '../../config';
import { logger } from '@/lib/logger';
import { MAIN_DATABASE_CONNECTION, prepareConnection } from './prepare-connection';
import { applyMainForeignKeySetting } from './main-foreign-keys';
import { getErrorMessage } from '@/lib/error-utils';

let readonlyDatabase: DatabaseType | null = null;

const log = logger.child({ module: 'database:child-client' });

export function getReadonlyChildSQLiteClient(config: SQLiteConfig): DatabaseType {
  if (readonlyDatabase) return readonlyDatabase;

  if (!process.env.ENCRYPTION_MASTER_PEPPER) {
    throw new Error(
      'Child SQLCipher client cannot open readonly connection: ' +
      'ENCRYPTION_MASTER_PEPPER is not set in the child process environment.'
    );
  }

  log.info('Opening readonly SQLCipher connection in job-runner child', {
    path: config.path,
  });

  const db = new Database(config.path, { readonly: true });

  try {
    // The same key, SQL functions and verify probe as the parent's connection
    // (the pepper is guaranteed present by the guard above).
    prepareConnection(db, MAIN_DATABASE_CONNECTION);

    // The same foreign-key rule as the parent's connection, `OFF` included.
    applyMainForeignKeySetting(db, config);
    db.pragma(`busy_timeout = ${config.busyTimeout}`);
    db.pragma(`cache_size = ${config.cacheSize}`);
    db.pragma('mmap_size = 268435456');
    db.pragma('temp_store = MEMORY');
  } catch (error) {
    log.error('Could not prepare the readonly SQLCipher connection; closing it', {
      path: config.path,
      error: getErrorMessage(error),
    });
    db.close();
    throw error;
  }

  log.debug('Readonly SQLCipher connection prepared in job-runner child', { path: config.path });
  readonlyDatabase = db;
  return readonlyDatabase;
}
