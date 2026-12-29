/**
 * The main database's raw connection, for the repositories that go to it
 * directly.
 *
 * Most repositories reach the main database through the collection layer and
 * never see a connection. The few that read it with SQL of their own take it
 * from here, so "the main database is not open yet" is one check with one
 * message rather than a copy in each file. A transaction is a unit of work
 * (`lib/database/unit-of-work.ts`), which takes it here too. The mount-index and LLM-logs
 * databases have the same guard beside their clients
 * (`backends/sqlite/mount-index-guard.ts`, `llm-logs-guard.ts`).
 *
 * @module lib/database/repositories/main-db
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import { getRawDatabase } from '../backends/sqlite/client';
import { DatabaseUnavailableError } from '../repository-errors';

/**
 * Return the raw main database, or throw when it has not been initialized.
 *
 * @param who Names the caller in the error ("Wardrobe history"), so the
 *   failure a caller logs says whose write was refused.
 */
export function requireMainDb(who: string): DatabaseType {
  const db = getRawDatabase();
  if (!db) {
    throw new DatabaseUnavailableError(`${who}: the main database is not initialized`);
  }
  return db;
}
