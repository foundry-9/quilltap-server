/**
 * Opening and closing a sibling database (the mount index, the LLM logs).
 *
 * One implementation for both. `mount-index-client.ts` and
 * `llm-logs-client.ts` each make one client from their
 * {@link SiblingDatabaseSpec} and export it under the names their callers
 * use.
 *
 * - A singleton connection per database, kept on `globalThis`: read-write in
 *   the parent, read-only in the forked job child (the parent is the only
 *   writer of every database, these two included — #404)
 * - WAL or single-file journal (set by the parent only), busy timeout, cache
 *   and mmap from the config
 * - Opened through the cold-open retry ladder
 * - Graceful degradation: if the database cannot be opened the app continues
 *   without it (every `safeQuery` fallback handles this)
 *
 * @module lib/database/backends/sqlite/sibling-client
 */

import Database, { Database as DatabaseType } from 'better-sqlite3';
import type { SQLiteConfig } from '../../config';
import { logger } from '@/lib/logger';
import { openWithColdOpenRetry } from './cold-open-retry';
import { prepareConnection } from './prepare-connection';
import { applyJournalMode } from './journal-mode';
import {
  getRawSiblingDatabase,
  setSiblingDatabase,
  setSiblingDegraded,
  type SiblingDatabaseSpec,
} from './sibling-database';
import { isJobChild } from '@/lib/process/runtime';
import { getErrorMessage } from '@/lib/error-utils';

/**
 * The two protection steps a close runs. Passed in by the sibling's client
 * module from its own protection module, which is the seam tests replace.
 */
export interface SiblingShutdownProtection {
  stopPeriodicCheckpoints(): void;
  runShutdownCheckpoint(db: DatabaseType): void;
}

export interface SiblingClient {
  /**
   * Initialize and return the sibling's connection, or return the one
   * already open.
   *
   * @param config - SQLite config from the sibling's own loader
   * @returns The database instance, or null if opening failed (degraded mode)
   */
  open(config: SQLiteConfig): DatabaseType | null;
  /**
   * Close the sibling's connection: stop periodic checkpoints, run a
   * TRUNCATE checkpoint, optimize, close (a read-only connection skips the
   * checkpoint and the optimize). Never throws.
   *
   * @returns false when the close failed (logged): the handle is let go of,
   *   but may still be open on the file. True when it closed, or nothing was
   *   open.
   */
  close(): boolean;
}

/**
 * @param openFile - opens the file read-write in the parent, unprepared. Left
 *   out, a file that is not there is made, which is right for the LLM logs
 *   alone: a new file there loses only logs.
 */
export function createSiblingClient(
  spec: SiblingDatabaseSpec,
  protection: SiblingShutdownProtection,
  openFile: (path: string) => DatabaseType = (path) => new Database(path),
): SiblingClient {
  const log = logger.child({ module: spec.clientLogModule });

  /**
   * One attempt to open + key + verify + configure. Throws on any failure,
   * closing the connection first, so the caller can retry. On success,
   * returns a fully configured connection.
   */
  function attemptOpen(config: SQLiteConfig): DatabaseType {
    // The forked job child reads these databases and never writes them: its
    // writes are buffered and applied by the parent. Opening read-only makes
    // that a fact rather than a convention — a write that slips past the
    // buffer fails loudly instead of landing beside the parent's applier.
    const readOnly = isJobChild();
    const db = readOnly ? new Database(config.path, { readonly: true }) : openFile(config.path);
    let configured = false;
    try {
      // Key, SQL functions, verify probe. The probe is where a flaky iCloud
      // Drive / VirtioFS cold read bites, so it sits inside this try and the
      // retry ladder outside can recover.
      if (prepareConnection(db, spec)) {
        log.debug(`SQLCipher key set on ${spec.label} database`);
      }

      // Journal mode defaults to a single-file mode (truncate) for safety on
      // cloud-synced data directories; WAL is opt-in via SQLITE_WAL_MODE=true.
      // It is a property of the file, which only the parent sets: changing it
      // takes a write, and a read-only connection reads whatever mode the
      // parent left.
      if (readOnly) {
        log.debug(`${spec.title} database opened read-only in the job child; journal mode left to the parent`);
      } else {
        applyJournalMode(db, config);
      }
      db.pragma(`synchronous = ${config.synchronous}`);
      db.pragma(`busy_timeout = ${config.busyTimeout}`);
      db.pragma(`cache_size = ${config.cacheSize}`);
      db.pragma('mmap_size = 268435456'); // 256MB
      db.pragma('temp_store = MEMORY');

      // Foreign keys are only ever switched ON here, never OFF. The driver is
      // built with them on by default, so a config of `foreignKeys: false`
      // (the LLM logs) has always meant "issue no pragma", and that
      // connection enforces them all the same. Writing `foreign_keys = OFF`
      // for it would be a change of behaviour, not a tidy-up.
      if (config.foreignKeys) {
        db.pragma('foreign_keys = ON');
      } else {
        log.debug(`${spec.title} database: no foreign_keys pragma issued, the driver default applies`);
      }

      configured = true;
      return db;
    } finally {
      if (!configured) {
        try { db.close(); } catch { /* ignore */ }
      }
    }
  }

  return {
    open(config) {
      const existing = getRawSiblingDatabase(spec);
      if (existing) {
        return existing;
      }

      log.info(`Initializing ${spec.label} database connection`, {
        path: config.path,
        walMode: config.walMode,
      });

      // A single transient failure during cold open — typically `file is not
      // a database` from a bind-mounted iCloud Drive returning incomplete
      // page-1 bytes to Docker — used to lock the connection into degraded
      // mode for the whole process lifetime. The ladder gives the filesystem
      // a moment to settle before we give up.
      const result = openWithColdOpenRetry(spec.title, config.path, log, () => attemptOpen(config));
      if (result.ok) {
        setSiblingDatabase(spec, result.value);
        setSiblingDegraded(spec, false);

        log.info(`${spec.title} database connection established`, {
          path: config.path,
          attempts: result.attempts,
        });

        return result.value;
      }

      log.error(`Failed to initialize ${spec.label} database — entering degraded mode`, {
        path: config.path,
        attempts: result.attempts,
        error: getErrorMessage(result.error),
      });
      setSiblingDegraded(spec, true);
      return null;
    },

    close() {
      const db = getRawSiblingDatabase(spec);
      if (!db) {
        return true;
      }

      try {
        log.info(`Closing ${spec.label} database connection`);

        protection.stopPeriodicCheckpoints();

        if (db.readonly) {
          log.debug(`Read-only ${spec.label} connection: no shutdown checkpoint or optimize`);
        } else {
          protection.runShutdownCheckpoint(db);

          try {
            db.pragma('optimize');
          } catch {
            // Best-effort
          }
        }

        db.close();
        log.info(`${spec.title} database connection closed`);
        return true;
      } catch (error) {
        log.error(`Error closing ${spec.label} database connection`, {
          error: getErrorMessage(error),
        });
        // Never throw — shutdown must proceed
        return false;
      } finally {
        setSiblingDatabase(spec, undefined);
      }
    },
  };
}
