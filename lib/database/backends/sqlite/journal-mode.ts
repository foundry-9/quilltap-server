/**
 * The one place a Quilltap connection's journal mode is set (#419).
 *
 * Journal mode belongs to the file as much as to the connection: WAL is
 * recorded in the database header, so a single connection that asks for it
 * puts the file into WAL, with `-wal` and `-shm` files beside it, for every
 * connection after. The default is `truncate`, a single-file mode that is safe
 * in a cloud-synced data directory; WAL is opt-in with SQLITE_WAL_MODE=true
 * (`loadJournalSettings` in `lib/database/config.ts`).
 *
 * The server's clients, the migration layer's connections and the migrations'
 * own connections all set the mode here, so none of them can put the files in
 * a mode the setting did not ask for. The encryption converter
 * (`lib/startup/db-encryption-converter.ts`) is the one exception: the rekey
 * needs DELETE, and it leaves the file in TRUNCATE for the next open to
 * reconfigure. `journal-mode-chokepoint.test.ts` holds the line.
 */

import path from 'path';
import type { Database as DatabaseType } from 'better-sqlite3';
import { logger } from '@/lib/logger';
import { loadJournalSettings, type SQLiteConfig } from '../../config';

export type JournalSettings = Pick<SQLiteConfig, 'walMode' | 'journalMode'>;

const LOG_MODULE = 'database:journal-mode';

/** The journal mode the settings ask for, lower-cased as SQLite reports it. */
export function journalModeFor(settings: JournalSettings): string {
  return settings.walMode ? 'wal' : settings.journalMode.toLowerCase();
}

/**
 * Set the configured journal mode on a connection and check what SQLite did.
 *
 * SQLite answers `PRAGMA journal_mode = X` with the mode the connection is in
 * afterwards. Some refusals throw (leaving WAL while another connection is
 * reading is SQLITE_BUSY, which reaches the caller), but others are silent:
 * WAL on a file whose filesystem cannot give it shared memory answers with the
 * old mode. So the answer is compared with the request, and a mismatch is a
 * warning rather than a debug line nobody reads.
 *
 * A read-only connection (the job child's) cannot change the mode, which
 * takes a write; it keeps whatever the file has, and nothing is issued.
 *
 * @param settings defaults to the environment's (`loadJournalSettings`)
 * @returns the mode the connection is in, or null when nothing was set or
 *   SQLite gave no readable answer
 */
export function applyJournalMode(
  db: DatabaseType,
  settings: JournalSettings = loadJournalSettings(),
): string | null {
  const log = logger.child({ module: LOG_MODULE });
  const database = typeof db.name === 'string' && db.name ? path.basename(db.name) : 'database';

  if (db.readonly) {
    log.debug('Read-only connection; journal mode left as the file has it', {
      database,
    });
    return null;
  }

  const wanted = journalModeFor(settings);
  const answer = db.pragma(`journal_mode = ${wanted}`, { simple: true });
  if (typeof answer !== 'string') {
    log.debug('SQLite gave no readable answer to the journal mode pragma', {
      database,
      wanted,
      answer: String(answer),
    });
    return null;
  }

  const actual = answer.toLowerCase();
  // An in-memory database is always in `memory` mode, whatever is asked.
  if (actual === wanted || (db.memory && actual === 'memory')) {
    log.debug('Journal mode set', { database, journalMode: actual });
  } else {
    log.warn('SQLite kept a different journal mode from the one configured', {
      database,
      wanted,
      actual,
    });
  }
  return actual;
}
