/**
 * Whether a migration is recorded as completed in the migrations ledger
 * (`migrations_state`), asked on a connection the caller already holds.
 *
 * The runner's own reader (`loadMigrationState`, `migrations/state.ts`) opens
 * the migration connection; a start-up step that runs after the migrations,
 * in the server, asks here on the main connection instead. A read only: a
 * missing ledger table answers false.
 *
 * @module migrations/lib/ledger-read
 */

/** What the read needs: better-sqlite3's `Database`, or anything shaped like it. */
interface LedgerDb {
  prepare(sql: string): { get(...params: unknown[]): unknown };
}

export function isMigrationRecordedIn(db: LedgerDb, migrationId: string): boolean {
  const ledger = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'migrations_state'`).get();
  if (!ledger) return false;
  return !!db.prepare('SELECT 1 FROM "migrations_state" WHERE "id" = ?').get(migrationId);
}
