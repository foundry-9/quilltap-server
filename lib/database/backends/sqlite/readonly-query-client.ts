/**
 * Read-only query connections
 *
 * Tools that run model-authored SQL (the Brahma console's `run_sql`) must not
 * share the server's read-write handles. This module opens a separate
 * `readonly: true` connection to the same database file, prepared through
 * {@link prepareConnection} like the database's own connection — same key,
 * same SQL functions — and caches one per file. Statements prepared on it
 * have nothing to write to, whatever the statement text does at prepare time.
 *
 * @module lib/database/backends/sqlite/readonly-query-client
 */

import Database, { Database as DatabaseType } from 'better-sqlite3';
import { logger } from '@/lib/logger';
import { MAIN_DATABASE_CONNECTION, prepareConnection } from './prepare-connection';
import { siblingSpecForHandle } from './sibling-database';

const log = logger.child({ module: 'database:readonly-query-client' });

declare global {
  var __quilltapReadonlyQueryClients: Map<string, DatabaseType> | undefined;
}

function cache(): Map<string, DatabaseType> {
  if (!globalThis.__quilltapReadonlyQueryClients) {
    globalThis.__quilltapReadonlyQueryClients = new Map();
  }
  return globalThis.__quilltapReadonlyQueryClients;
}

/** True when the handle is backed by a real file (not in-memory / temp). */
function fileBacked(db: DatabaseType): boolean {
  const name = db.name;
  return typeof name === 'string' && name.length > 0 && name !== ':memory:' && !name.startsWith('file::memory:');
}

export interface ReadonlyQueryClientOptions {
  /**
   * Runs once, when the connection is first opened, before `query_only` is
   * switched on: the one moment temporary objects (a `TEMP VIEW`) can be made
   * on a read-only connection. A failure is logged and the connection is
   * still used.
   */
  prepare?: (db: DatabaseType) => void;
}

/**
 * Return a read-only connection to the same file as `rwHandle`, or `null`
 * when the handle is not file-backed or the read-only open fails.
 */
export function getReadonlyQueryClient(
  rwHandle: DatabaseType,
  options: ReadonlyQueryClientOptions = {},
): DatabaseType | null {
  if (!fileBacked(rwHandle)) return null;
  const path = rwHandle.name;
  const existing = cache().get(path);
  if (existing && existing.open) return existing;

  // The read-only twin gets what the database's own connection has. Only a
  // sibling database adds anything to the base set (the LLM logs' `regexp`,
  // which `run_sql` tells the model it may use); any other handle is the main
  // database's.
  const sibling = siblingSpecForHandle(rwHandle);

  try {
    const db = new Database(path, { readonly: true });
    try {
      // Key, SQL functions, and the verify probe that forces decryption of
      // page 1.
      prepareConnection(db, sibling ?? MAIN_DATABASE_CONNECTION);
      if (sibling) {
        log.debug('Read-only query connection prepared as a sibling database', {
          path,
          database: sibling.label,
          sqlFunctions: sibling.sqlFunctions.length,
        });
      }
      db.pragma('busy_timeout = 5000');
      if (options.prepare) {
        try {
          options.prepare(db);
        } catch (error) {
          log.warn('Read-only query connection preparation failed; continuing without it', {
            path,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      db.pragma('query_only = ON');
    } catch (error) {
      db.close();
      throw error;
    }
    cache().set(path, db);
    log.debug('Opened read-only query connection', { path });
    return db;
  } catch (error) {
    log.warn('Could not open read-only query connection', {
      path,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/** Close every cached read-only connection. Never throws. */
export function closeReadonlyQueryClients(): void {
  const clients = globalThis.__quilltapReadonlyQueryClients;
  if (!clients) return;
  for (const [path, db] of clients) {
    try {
      db.close();
      log.debug('Closed read-only query connection', { path });
    } catch (error) {
      log.debug('Error closing read-only query connection', {
        path,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  clients.clear();
}
