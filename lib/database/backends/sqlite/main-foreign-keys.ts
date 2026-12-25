/**
 * The main database's foreign-key rule, shared by the server's read-write
 * client (`client.ts`) and the job child's read-only one (`child-client.ts`).
 * Its own module so the two clients do not import each other.
 */

import type { Database as DatabaseType } from 'better-sqlite3';

import { logger } from '@/lib/logger';

import type { SQLiteConfig } from '../../config';

/**
 * Apply the main database's foreign-key setting to a connection: `ON`, or an
 * explicit `OFF` when `SQLITE_FOREIGN_KEYS=false`. Issuing nothing is not
 * "off": the driver is built with `SQLITE_DEFAULT_FOREIGN_KEYS=1`, so a
 * connection that is never told enforces foreign keys all the same (#406).
 *
 * The main database's rule only. The sibling databases keep their own in
 * `sibling-client.ts`.
 */
export function applyMainForeignKeySetting(db: DatabaseType, config: SQLiteConfig): void {
  const value = config.foreignKeys ? 'ON' : 'OFF';
  db.pragma(`foreign_keys = ${value}`);
  logger.debug('Main database foreign_keys pragma issued', { path: config.path, value });
}
