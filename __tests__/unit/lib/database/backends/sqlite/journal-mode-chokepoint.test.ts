/**
 * One journal-mode door (#419).
 *
 * WAL is recorded in the database file, so any connection that asks for it
 * changes the mode for every connection after. The migration layer and two
 * dozen migrations each asked for WAL by hand while the server defaulted to
 * `truncate`, which put every database into WAL at each boot.
 * `applyJournalMode` (`lib/database/backends/sqlite/journal-mode.ts`) is now
 * the only code that sets a journal mode.
 *
 * The encryption converter is the one exception: the rekey needs DELETE, and
 * it leaves the converted file in TRUNCATE for the next open to reconfigure.
 */

import { defineFence } from '../../../../../helpers/fence'

defineFence({
  name: 'only the journal-mode door sets a journal mode',
  door: 'applyJournalMode (lib/database/backends/sqlite/journal-mode.ts)',
  roots: ['server', 'lib', 'migrations', 'scripts', 'packages/quilltap/lib', 'packages/quilltap/bin'],
  extensions: ['.ts', '.tsx', '.js', '.mjs', '.cjs'],
  // A generated CLI bundle's source is scanned where it lives.
  exclude: [/\.generated\.js$/],
  sees: ['lib/database/backends/sqlite/journal-mode.ts', 'packages/quilltap/bin/quilltap.js'],
  find: /journal_mode\s*=/i,
  allowed: {
    'lib/database/backends/sqlite/journal-mode.ts': 'the door itself, which sets the mode',
    'lib/startup/db-encryption-converter.ts': 'the rekey needs DELETE, and leaves the file in TRUNCATE',
  },
  catches: ["db.pragma('journal_mode = WAL')", "db.exec('PRAGMA journal_mode=DELETE')"],
  passes: ["applyJournalMode(db, 'truncate')", "db.pragma('journal_mode')"],
})
