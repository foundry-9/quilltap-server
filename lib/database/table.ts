/**
 * One table of a database, typed by its definition in `lib/database/tables/`.
 *
 * Every method is synchronous and throws when it fails: nothing can run between
 * a read and the write that depends on it, and there is no fallback. A write
 * goes through the table of an open unit of work (`tx.table(definition)`,
 * `./unit-of-work`), which refuses in the job child and in a dry scope; a read
 * on its own goes through {@link readTable}.
 *
 * Rows are decoded and not validated: the repository validates. How a filter
 * is read is `./table-sql`, how a column is stored is `./table-codec`.
 *
 * @module lib/database/table
 */

import type { Database as DatabaseType, Statement as PreparedStatement } from 'better-sqlite3';
import type { z } from 'zod';

import { logger } from '@/lib/logger';

import { needsLegacyOwner, withLegacyOwner } from './legacy-owner-columns';
import { loggedUnreadable } from './log-unreadable';
import { QueryTranslationError } from './query-translation-error';
import { UnreadableColumnError } from './repository-errors';
import { decodeRow, encodeColumns, planOf, type ColumnFault, type SqlValue, type TablePlan } from './table-codec';
import {
  countersOf,
  countStatement,
  deleteStatement,
  flagOf,
  insertSql,
  jsonCheckOf,
  ROW_ID,
  selectStatement,
  updateStatement,
  type AllRows,
  type SqlFragment,
  type Statement,
  type Where,
} from './table-sql';
import type { TableDefinition } from './tables';

export { ALL_ROWS, whereSql, type AllRows, type SqlFragment, type Where } from './table-sql';

/** The stored row of a table. */
export type RowOf<D extends TableDefinition> = z.infer<D['schema']>;

type ColumnName<Row> = Extract<keyof Row, string>;

/** The columns of a row that hold a number, each with what to add to it. */
export type NumericPatch<Row> = {
  [K in ColumnName<Row> as NonNullable<Row[K]> extends number ? K : never]?: number;
};

export interface SelectOptions<Row, Flag extends string = string> {
  /** In the order they are named, or an order in SQL from `whereSql`. */
  orderBy?: { [K in ColumnName<Row>]?: 'asc' | 'desc' } | SqlFragment;
  /** At most this many rows; 0 is none. */
  limit?: number;
  offset?: number;
  /** Read these and nothing else. A column that is not named is not decoded, so a damaged one does no harm. */
  columns?: readonly ColumnName<Row>[];
  /**
   * Conditions answered for each row beside its columns, as true or false (NULL
   * is false), for a caller that must know which test the row met. A flag has no
   * column's name.
   */
  flags?: Readonly<Record<Flag, SqlFragment>>;
  /**
   * A row that cannot be read is left out and handed over here, once for each
   * row, with its first damaged column. It still counts towards `limit`.
   * Without this, such a row fails the select.
   */
  onUnreadable?: (error: UnreadableColumnError) => void;
}

/** What can be asked of a table. */
export interface TableReads<Row> {
  /** The row, or null when there is none. Throws when it cannot be read. */
  get(id: string): Row | null;
  /**
   * The row without the columns that could not be read, and those columns, for
   * a patch that may replace them. A caller that does not repair uses `get`.
   */
  getStored(id: string): { row: Partial<Row>; unreadable: readonly UnreadableColumnError[] } | null;
  select(where: Where<Row> | AllRows): Row[];
  select<K extends ColumnName<Row>, Flag extends string>(
    where: Where<Row> | AllRows,
    options: SelectOptions<Row, Flag> & { columns: readonly K[]; flags: Readonly<Record<Flag, SqlFragment>> },
  ): (Pick<Row, K> & Record<Flag, boolean>)[];
  select<K extends ColumnName<Row>>(
    where: Where<Row> | AllRows,
    options: SelectOptions<Row> & { columns: readonly K[] },
  ): Pick<Row, K>[];
  select(where: Where<Row> | AllRows, options: SelectOptions<Row>): Row[];
  count(where: Where<Row> | AllRows): number;
}

/**
 * A table of an open unit of work. A key that holds `undefined` is not named:
 * an insert leaves the column to its default, an update leaves it alone.
 * `null` clears a column.
 */
export interface Table<Row> extends TableReads<Row> {
  insert(row: Row): void;
  /** Insert every row; the number inserted. A failure throws, and the unit of work undoes the rest. */
  insertAll(rows: readonly Row[]): number;
  /** True when the row is there, also when `set` names nothing. */
  updateById(id: string, set: Partial<Row>): boolean;
  /** The number of matching rows. */
  updateWhere(where: Where<Row> | AllRows, set: Partial<Row>): number;
  /** Add to counters, and set other columns in the same statement. A counter that is NULL starts from 0. */
  increment(id: string, by: NumericPatch<Row>, set?: Partial<Row>): boolean;
  deleteById(id: string): boolean;
  deleteWhere(where: Where<Row> | AllRows): number;
}

const log = logger.child({ module: 'database:table' });

type Values = Readonly<Record<string, unknown>>;

/** A row's id as a filter. An object here would be read as a test, and match other rows. */
function byId(plan: TablePlan, id: unknown): Values {
  if (typeof id !== 'string') throw new QueryTranslationError(`An id of "${plan.table}" is text, not ${id === null ? 'null' : typeof id}`);
  return { id };
}

const idOf = (stored: Values): string | null => (typeof stored[ROW_ID] === 'string' ? stored[ROW_ID] : null);

/** Fail the read of a row, and say so in the log. */
function failUnreadable(table: string, id: string | null, { column, why }: ColumnFault): never {
  throw loggedUnreadable(new UnreadableColumnError(table, column, id, why), 'A stored column cannot be read', { collection: table, column, id });
}

/** The error for a caller that reports it itself. */
const handOver = (table: string, id: string | null, { column, why }: ColumnFault): UnreadableColumnError =>
  new UnreadableColumnError(table, column, id, why);

/**
 * The table of `definition` on the connection that `connect` answers. It is
 * asked at every call, so a table can stop working when its unit of work ends.
 * For `./unit-of-work`; a read outside of one uses {@link readTable}.
 */
export function openTable<D extends TableDefinition>(definition: D, connect: () => DatabaseType): Table<RowOf<D>> {
  const plan = planOf(definition);
  const { table } = plan;

  const run = ({ sql, params }: Statement): number => connect().prepare(sql).run(...params).changes;
  const count = (where: unknown): number => {
    const { sql, params } = countStatement(plan, where);
    return (connect().prepare(sql).get(...params) as { count: number }).count;
  };

  /** The matching rows as they are decoded, each with every fault in it. */
  const read = (where: unknown, columns: readonly string[], options: SelectOptions<never> = {}) => {
    const { sql, params, inside } = selectStatement(plan, where, columns, options);
    const flags = Object.keys(options.flags ?? {});
    return (connect().prepare(sql).all(...params) as Values[]).map((stored) => {
      const { row, faults } = decodeRow(plan, stored, columns);
      for (const column of inside) {
        if (stored[jsonCheckOf(column)] === 0 && !faults.some((fault) => fault.column === column)) {
          faults.push({ column, why: 'the filter could not look inside it: the stored text is not valid JSON' });
        }
      }
      for (const flag of flags) row[flag] = stored[flagOf(flag)] === 1;
      return { id: idOf(stored), row, faults };
    });
  };

  const select = (where: unknown, options: SelectOptions<never> = {}): Values[] => {
    const rows: Values[] = [];
    const found = read(where, options.columns ?? plan.rowColumns, options);
    for (const { id, row, faults: [fault] } of found) {
      if (!fault) rows.push(row);
      else if (options.onUnreadable) options.onUnreadable(handOver(table, id, fault));
      else failUnreadable(table, id, fault);
    }
    if (rows.length < found.length) log.debug('Rows left out of a select', { table, leftOut: found.length - rows.length });
    return rows;
  };

  const update = (where: unknown, set: Values, by?: Values): number => {
    const values = encodeColumns(plan, set);
    const counters = countersOf(plan, by ?? {});
    // Made first, so that a filter is refused whatever there is to write.
    const statement = updateStatement(plan, where, values, counters);
    // With nothing to write, the rows that match are still the answer.
    return values.size + counters.size === 0 ? count(where) : run(statement);
  };

  const insertAll = (rows: readonly Values[]): number => {
    if (rows.length === 0) return 0;
    const db = connect();
    const stampOwner = needsLegacyOwner(db, table);
    // One statement for each set of columns the rows have: a row may lack one that another has.
    const statements = new Map<string, PreparedStatement<SqlValue[]>>();
    for (const row of rows) {
      const values = encodeColumns(plan, withLegacyOwner(row, table, stampOwner));
      const sql = insertSql(plan, [...values.keys()]);
      let statement = statements.get(sql);
      if (!statement) statements.set(sql, (statement = db.prepare<SqlValue[]>(sql)));
      statement.run(...values.values());
    }
    log.debug('Rows inserted', { table, rows: rows.length, keySets: statements.size });
    return rows.length;
  };

  const untyped = {
    get: (id: string) => {
      const [found] = read(byId(plan, id), plan.rowColumns);
      if (!found) return null;
      if (found.faults.length > 0) failUnreadable(table, id, found.faults[0]);
      return found.row;
    },
    getStored: (id: string) => {
      const [found] = read(byId(plan, id), plan.rowColumns);
      if (!found) return null;
      if (found.faults.length > 0) {
        log.debug('A stored row has columns that cannot be read', { table, id, columns: found.faults.map(({ column }) => column) });
      }
      return { row: found.row, unreadable: found.faults.map((fault) => handOver(table, id, fault)) };
    },
    select,
    count,
    insert: (row: Values) => { insertAll([row]); },
    insertAll,
    updateById: (id: string, set: Values) => update(byId(plan, id), set) > 0,
    updateWhere: (where: unknown, set: Values) => {
      const changed = update(where, set);
      log.debug('Rows updated by a filter', { table, changed });
      return changed;
    },
    increment: (id: string, by: Values, set: Values = {}) => update(byId(plan, id), set, by) > 0,
    deleteById: (id: string) => run(deleteStatement(plan, byId(plan, id))) > 0,
    deleteWhere: (where: unknown) => {
      const deleted = run(deleteStatement(plan, where));
      log.debug('Rows deleted by a filter', { table, deleted });
      return deleted;
    },
  };
  // The statements work on names; the interface is what types them.
  return untyped as unknown as Table<RowOf<D>>;
}

/** The table of `definition` on an open connection, for reads outside a unit of work. */
export function readTable<D extends TableDefinition>(definition: D, db: DatabaseType): TableReads<RowOf<D>> {
  return openTable(definition, () => db);
}
