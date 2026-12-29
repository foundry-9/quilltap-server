/**
 * Make chosen reads of a real instance fail, between reads that succeed, with
 * the error the driver throws for a bad disk. For a suite on `./real-instance`:
 * a stand-in that rejects can fail where the real finder answers empty.
 */

import type { Database } from 'better-sqlite3';
import { sqliteError } from './sqlite-fault';

export type Matches = (sql: string, args: unknown[]) => boolean;

/**
 * Run `work` while the `nth` read that `matches` (every one, without `nth`)
 * fails as a disk error does. `hits` counts the reads that matched, and
 * `failed` is the statement that failed last.
 */
export async function whileReadsFail<T>(
  db: Database,
  matches: Matches,
  work: () => Promise<T>,
  nth?: number,
): Promise<{ hits: number; failed?: string; result?: T; error?: Error }> {
  let hits = 0;
  let failed: string | undefined;
  const real = db.prepare.bind(db);
  const fail = (sql: string, args: unknown[]) => {
    if (matches(sql, args) && (++hits === nth || nth === undefined)) {
      failed = sql;
      throw sqliteError('SQLITE_IOERR');
    }
  };
  db.prepare = ((sql: string) => {
    const statement = real(sql) as unknown as Record<string, unknown>;
    for (const method of ['get', 'all'] as const) {
      const run = (statement[method] as (...args: unknown[]) => unknown).bind(statement);
      statement[method] = (...args: unknown[]) => { fail(sql, args); return run(...args); };
    }
    return statement;
  }) as unknown as typeof db.prepare;
  try {
    return { result: await work(), hits, failed };
  } catch (error) {
    return { error: error as Error, hits, failed };
  } finally {
    delete (db as { prepare?: unknown }).prepare;
  }
}
