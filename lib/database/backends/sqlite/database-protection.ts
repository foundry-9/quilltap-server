/**
 * Database protection: the integrity check and the WAL checkpoints.
 *
 * One implementation for all three databases. `protection.ts` (main),
 * `mount-index-protection.ts` and `llm-logs-protection.ts` each make one
 * instance from a {@link DatabaseProtectionSpec} and export it under the
 * names their callers already use.
 *
 * - Integrity check on startup
 * - Periodic PASSIVE checkpoints, so the WAL file stays small
 * - A TRUNCATE checkpoint at shutdown, so the `.db` file is self-contained
 * - A PASSIVE checkpoint before a logical backup, so it reads current data
 *
 * Every function takes the connection as a parameter, so this module imports
 * no client and no client's state. What a failed integrity check means for
 * the database is the owner's business: it is told through
 * `onIntegrityFailure`.
 *
 * @module lib/database/backends/sqlite/database-protection
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import { logger } from '@/lib/logger';

// ============================================================================
// HMR-Safe Global State
// ============================================================================

// Each database's interval lives on globalThis so it survives Next.js hot
// module replacement. The names are assigned directly by tests; never rename.
declare global {
  var __quilltapCheckpointInterval: ReturnType<typeof setInterval> | undefined;
  var __quilltapMountIndexCheckpointInterval: ReturnType<typeof setInterval> | undefined;
  var __quilltapLLMLogsCheckpointInterval: ReturnType<typeof setInterval> | undefined;
}

/** Periodic checkpoint interval: 5 minutes */
const CHECKPOINT_INTERVAL_MS = 5 * 60 * 1000;

// ============================================================================
// Spec
// ============================================================================

export interface DatabaseProtectionSpec {
  /** The `module` field on this database's protection log lines. */
  readonly logModule: string;
  /**
   * The database's name as it reads inside a log line ("mount index",
   * "LLM logs"). Omitted for the main database, whose lines name none:
   * "Periodic WAL checkpoint failed" against "Mount index periodic WAL
   * checkpoint failed".
   */
  readonly label?: string;
  /** The `globalThis` slot that holds this database's checkpoint interval. */
  readonly intervalKey:
    | '__quilltapCheckpointInterval'
    | '__quilltapMountIndexCheckpointInterval'
    | '__quilltapLLMLogsCheckpointInterval';
  /**
   * Called when the integrity check fails or throws. A database that can run
   * degraded passes the function that marks it so, and its failure lines then
   * end "— entering degraded mode". The main database passes nothing.
   */
  readonly onIntegrityFailure?: () => void;
}

export interface DatabaseProtection {
  /**
   * Run `PRAGMA quick_check` — faster than a full `integrity_check`, and it
   * still catches most corruption (B-tree structure, cell content, free-list
   * consistency). Never throws.
   *
   * @returns true if the check passes, false if it fails or throws
   */
  runIntegrityCheck(db: DatabaseType): boolean;
  /**
   * Run `wal_checkpoint(PASSIVE)` every five minutes. PASSIVE moves pages
   * from the WAL into the database file without blocking readers or writers.
   * Replaces any interval already running for this database.
   */
  startPeriodicCheckpoints(db: DatabaseType): void;
  /** Stop the periodic checkpoints. Safe to call when none are running. */
  stopPeriodicCheckpoints(): void;
  /**
   * Run `wal_checkpoint(TRUNCATE)` for a clean shutdown: every WAL page is
   * written back and the WAL file cut to zero length. Never throws — a failed
   * checkpoint must not stop shutdown.
   */
  runShutdownCheckpoint(db: DatabaseType): void;
  /**
   * Run `wal_checkpoint(PASSIVE)` before a logical backup, so a backup that
   * reads through the repositories sees current data. Never throws.
   */
  runBackupCheckpoint(db: DatabaseType): void;
}

// ============================================================================
// Implementation
// ============================================================================

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Build the protection functions for one database.
 */
export function createDatabaseProtection(spec: DatabaseProtectionSpec): DatabaseProtection {
  const log = logger.child({ module: spec.logModule });

  /** `phrase` with the database's name in front, as it reads mid-sentence. */
  const named = (phrase: string) => (spec.label ? `${spec.label} ${phrase}` : phrase);
  /** The same, starting a log line. */
  const line = (phrase: string) => capitalize(named(phrase));
  const degrades = spec.onIntegrityFailure ? ' — entering degraded mode' : '';

  function stopPeriodicCheckpoints(): void {
    const interval = globalThis[spec.intervalKey];
    if (interval) {
      clearInterval(interval);
      globalThis[spec.intervalKey] = undefined;
      log.debug(`Stopped ${named('periodic WAL checkpoints')}`);
    }
  }

  return {
    runIntegrityCheck(db) {
      try {
        const result = db.pragma('quick_check', { simple: true }) as string;
        const passed = result === 'ok';

        if (passed) {
          log.info(line('database integrity check passed'));
        } else {
          log.error(`${line('database integrity check FAILED')}${degrades}`, {
            result,
          });
          spec.onIntegrityFailure?.();
        }

        return passed;
      } catch (error) {
        log.error(`${line('database integrity check threw an error')}${degrades}`, {
          error: errorMessage(error),
        });
        spec.onIntegrityFailure?.();
        return false;
      }
    },

    startPeriodicCheckpoints(db) {
      // Clear any existing interval (HMR safety)
      stopPeriodicCheckpoints();

      log.info(`Starting ${named('periodic WAL checkpoints')}`, {
        intervalMs: CHECKPOINT_INTERVAL_MS,
      });

      const interval = setInterval(() => {
        try {
          log.debug(`Running ${named('periodic WAL checkpoint (PASSIVE)')}`);
          const result = db.pragma('wal_checkpoint(PASSIVE)');
          log.debug(line('periodic WAL checkpoint completed'), { result });
        } catch (error) {
          log.error(line('periodic WAL checkpoint failed'), {
            error: errorMessage(error),
          });
        }
      }, CHECKPOINT_INTERVAL_MS);

      // Don't let this interval prevent Node.js from exiting
      if (typeof interval.unref === 'function') {
        interval.unref();
      }

      globalThis[spec.intervalKey] = interval;
    },

    stopPeriodicCheckpoints,

    runShutdownCheckpoint(db) {
      try {
        log.info(`Running ${named('shutdown WAL checkpoint (TRUNCATE)')}`);
        const result = db.pragma('wal_checkpoint(TRUNCATE)');
        log.info(line('shutdown WAL checkpoint completed'), { result });
      } catch (error) {
        log.error(line('shutdown WAL checkpoint failed'), {
          error: errorMessage(error),
        });
        // Never throw — shutdown must proceed
      }
    },

    runBackupCheckpoint(db) {
      try {
        log.info(`Running ${named('pre-backup WAL checkpoint (PASSIVE)')}`);
        const result = db.pragma('wal_checkpoint(PASSIVE)');
        log.info(line('pre-backup WAL checkpoint completed'), { result });
      } catch (error) {
        log.error(line('pre-backup WAL checkpoint failed'), {
          error: errorMessage(error),
        });
        // Never throw — backup should proceed regardless
      }
    },
  };
}
