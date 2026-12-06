/**
 * What a connection to a Quilltap database needs before first use.
 *
 * A freshly opened handle is not yet usable: the file is encrypted until the
 * key pragma runs, raw SQL over a compressed column fails until `qt_text` is
 * registered, and a database may promise further SQL functions (the LLM logs
 * promise `regexp`). {@link prepareConnection} does all of that in the one
 * order that works, then reads page 1 so a wrong key or a damaged file fails
 * here rather than at some caller's first query.
 *
 * Every connection to the same database must be prepared from the same
 * {@link ConnectionSpec}. `run_sql` told the model `REGEXP` works on the LLM
 * logs while the read-only connection it runs on had only `qt_text`, because
 * each opener spelled this list out for itself.
 *
 * Used by every opener: the main client and the job child's client
 * (`client.ts`, `child-client.ts`, both with {@link MAIN_DATABASE_CONNECTION}),
 * the sibling databases' opener (`sibling-client.ts`) and the read-only query
 * connections (`readonly-query-client.ts`).
 *
 * @module lib/database/backends/sqlite/prepare-connection
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import { applySqlcipherKey } from './sqlcipher-key';
import { registerTextCodecFunction } from './text-codec-function';

/** Registers one SQL function on a connection, e.g. `registerRegexpFunction`. */
export type SqlFunctionRegistrar = (db: DatabaseType) => void;

/** What one database's connections carry beyond the key and `qt_text`. */
export interface ConnectionSpec {
  /** SQL functions every connection to this database registers, in order. */
  readonly sqlFunctions: readonly SqlFunctionRegistrar[];
}

/** A database whose connections need nothing beyond the key and `qt_text`. */
export const PLAIN_CONNECTION: ConnectionSpec = { sqlFunctions: [] };

/**
 * The main database's connections: the server's read-write client, the job
 * child's read-only one and `run_sql`'s read-only twin. A SQL function the
 * main database promises is added here, and all three get it.
 */
export const MAIN_DATABASE_CONNECTION: ConnectionSpec = PLAIN_CONNECTION;

/**
 * Key a freshly opened connection, register its SQL functions and verify it
 * can read the file. Throws when the verify probe fails; the caller owns the
 * handle and closes it.
 *
 * @returns `true` when a key was applied, `false` for a plaintext database
 *   (no pepper set).
 */
export function prepareConnection(db: DatabaseType, spec: ConnectionSpec): boolean {
  // The key MUST be the first thing to touch the connection.
  const keyed = applySqlcipherKey(db);

  registerTextCodecFunction(db);
  for (const register of spec.sqlFunctions) {
    register(db);
  }

  // Verify probe: forces the cipher to decrypt page 1 and parse the SQLite
  // header, so a wrong key surfaces as `file is not a database` here. It is
  // also where a flaky iCloud Drive / VirtioFS cold read fails, which is why
  // the sibling opener runs it inside its retry ladder.
  db.prepare('SELECT count(*) AS cnt FROM sqlite_master').get();

  return keyed;
}
