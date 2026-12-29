/**
 * Rows of a table that hold only the columns asked for, decoded and validated
 * for those columns alone.
 *
 * A repository reads through `selectColumns` and `readInBatches` of its base
 * class. The function here is for them, and for the chat operations, which have
 * no base class of their own.
 *
 * @module database/repositories/select-columns
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import type { z } from 'zod';

import { processSingleton } from '@/lib/utils/process-singleton';
import { QueryTranslationError } from '../query-translation-error';
import { readTable, type SelectOptions, type TableReads, type Where } from '../table';
import type { TableDefinition } from '../tables/define-table';
import type { SkippedRow } from './every-row';
import { keepSound } from './stored-row';

export type ColumnName<Row> = Extract<keyof Row, string>;

export interface SelectColumnsOptions<Row> extends Pick<SelectOptions<Row>, 'orderBy' | 'limit' | 'offset'> {
  /**
   * Is handed each row that was left out, for a caller that must account for
   * every row. The warning is logged all the same.
   */
  onSkipped?: (row: SkippedRow) => void;
}

export interface SelectedRows<Row> {
  rows: Row[];
  /** How many rows matched, before any was left out. */
  read: number;
  /** The highest id of them, in the order SQLite gives ids; null when none has one that can be read. */
  lastId: string | null;
}

/** The schema of each set of columns that was asked for. */
const picked = processSingleton('database.columnSchemas', () => new WeakMap<TableDefinition, Map<string, z.ZodObject>>());

function schemaOf(table: TableDefinition, columns: readonly string[]): z.ZodObject {
  const unknown = columns.find((column) => !Object.hasOwn(table.schema.shape, column));
  if (unknown !== undefined) throw new QueryTranslationError(`"${table.name}"."${unknown}" is not a column of its rows`);
  let ofTable = picked.get(table);
  if (!ofTable) picked.set(table, (ofTable = new Map()));
  const key = [...columns].sort().join(' ');
  let schema = ofTable.get(key);
  if (!schema) {
    const mask = Object.fromEntries(columns.map((column) => [column, true as const]));
    schema = table.schema.pick(mask as typeof mask & Record<number, never>);
    ofTable.set(key, schema);
  }
  return schema;
}

const higher = (a: string | null, b: string | null): string | null => {
  if (a === null || b === null) return a ?? b;
  // SQLite compares the bytes; JavaScript would compare UTF-16 units.
  return Buffer.compare(Buffer.from(a), Buffer.from(b)) >= 0 ? a : b;
};

/**
 * The matching rows, with `columns` and nothing else. A row whose column cannot
 * be decoded or does not validate is left out, with one warning for the read,
 * and still counts towards the limit. The row's id is always read, so that what
 * was left out can be named.
 *
 * @throws whatever the read threw; the caller stands in a `safeQuery`
 */
export function selectSoundRows<Row, K extends ColumnName<Row>>(
  table: TableDefinition,
  db: DatabaseType,
  columns: readonly K[],
  where: Where<Row>,
  { onSkipped, ...shape }: SelectColumnsOptions<Row> = {},
): SelectedRows<Pick<Row, K>> {
  const schema = schemaOf(table, columns);
  const unreadable: SkippedRow[] = [];
  const found = (readTable(table, db) as unknown as TableReads<Row>).select(where, {
    ...shape,
    columns: [...new Set<ColumnName<Row>>([...columns, 'id' as ColumnName<Row>])],
    onUnreadable: ({ id, issues }) => { unreadable.push({ id, reason: 'invalid', issues }); },
  }) as Array<{ id?: unknown }>;
  const { rows, skipped } = keepSound(table.name, found, (row) => schema.parse(row) as Pick<Row, K>, unreadable);
  if (onSkipped) for (const row of skipped) onSkipped(row);
  const last = found.at(-1)?.id;
  return {
    rows,
    read: found.length + unreadable.length,
    lastId: unreadable.reduce((id, row) => higher(id, row.id), typeof last === 'string' ? last : null),
  };
}
