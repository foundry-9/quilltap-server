/**
 * Restore and import for the chat ledgers: rows written as given, ids kept.
 *
 * The ledger tables (`chat_avatar_timeline`, `chat_wardrobe_history`,
 * `chat_disguise_timeline`, `held_mail`) are raw-SQL tables, each with a DDL
 * module that owns its column list and its one INSERT. Restore and import
 * replay backed-up rows through {@link upsertLedgerRows}: one
 * `INSERT … ON CONFLICT ("id") DO UPDATE SET …` per row, a failing row logged
 * and skipped, a debug count at the end. The SET list is derived from the
 * column list, so a column added to a table's list is updated on a restore as
 * well as inserted.
 *
 * @module database/repositories/ledger-upsert
 */

import { rawQuery } from '../manager';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';

/** One ledger table's upsert: where the rows go and how a row is bound. */
export interface LedgerUpsertSpec<R extends { id: string }> {
  /** The table's one INSERT, positional in {@link columns} order. */
  insertSql: string;
  /** Every column the INSERT names, in its order. */
  columns: readonly string[];
  /**
   * Columns a conflicting row keeps as they are (beside `id`, which is never
   * rewritten): a ledger row's owner keys, say.
   */
  keepOnConflict?: readonly string[];
  /** The INSERT's parameters for one row, in {@link columns} order. */
  params: (row: R) => unknown[];
  /** Log module tag, e.g. `held-mail`. */
  module: string;
  /** The warning for a skipped row, e.g. "Skipped a held letter that could not be written". */
  skippedMessage: string;
  /** The closing debug line, e.g. "Upserted held letters". */
  upsertedMessage: string;
  /** Extra context for a skipped row's warning (the id is always included). */
  describe?: (row: R) => Record<string, unknown>;
}

/** How a bulk write answers a row that fails. */
export interface LedgerUpsertOptions {
  /**
   * Asked of a failed row's error: true rethrows it instead of skipping the
   * row. A caller inside a transaction uses it to roll back on a failed write
   * while still skipping a row that is itself at fault (#1099).
   */
  abortOn?: (error: unknown) => boolean;
}

/** The SQL that upserts one row: the INSERT plus a SET of every other column. */
export function ledgerUpsertSql(
  insertSql: string,
  columns: readonly string[],
  keepOnConflict: readonly string[] = [],
): string {
  const kept = new Set(['id', ...keepOnConflict]);
  const set = columns
    .filter((column) => !kept.has(column))
    .map((column) => `"${column}" = excluded."${column}"`)
    .join(', ');
  return `${insertSql} ON CONFLICT ("id") DO UPDATE SET ${set}`;
}

/**
 * Write rows as given, ids preserved, one statement per row. A row that fails
 * (a broken invariant, a bad value) is logged and skipped rather than failing
 * the whole restore, unless the caller's `abortOn` says otherwise.
 *
 * @returns how many rows were written: fewer than given means some were skipped.
 */
export async function upsertLedgerRows<R extends { id: string }>(
  spec: LedgerUpsertSpec<R>,
  rows: readonly R[],
  options: LedgerUpsertOptions = {},
): Promise<number> {
  const sql = ledgerUpsertSql(spec.insertSql, spec.columns, spec.keepOnConflict);
  let written = 0;
  for (const row of rows) {
    try {
      await rawQuery(sql, spec.params(row));
      written += 1;
    } catch (error) {
      if (options.abortOn?.(error)) {
        logger.debug('Abandoned a ledger upsert at a row that could not be written', {
          module: spec.module, id: row.id, written, error: getErrorMessage(error),
        });
        throw error;
      }
      logger.warn(spec.skippedMessage, {
        module: spec.module,
        id: row.id,
        ...(spec.describe ? spec.describe(row) : {}),
        error: getErrorMessage(error),
      });
    }
  }
  logger.debug(spec.upsertedMessage, { module: spec.module, requested: rows.length, written });
  return written;
}
