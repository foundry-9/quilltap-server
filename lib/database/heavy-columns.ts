/**
 * The columns that cost more to read than the rest of their row: long text,
 * vectors, large JSON. A table's definition names them (`heavy`, in
 * `lib/database/tables/`), and this module reads them from there, so there is
 * one list.
 *
 * A method that lists rows selects {@link lightColumns}, and names a heavy
 * column beside them when it needs one. `heavy-columns.test.ts` fails on a
 * vector or a compressed column that is not in the list.
 *
 * @module lib/database/heavy-columns
 */

import type { z } from 'zod';
import { ALL_TABLES, type RegisteredTable, type TableDefinition } from './tables';

type RowTable = Extract<RegisteredTable, { kind: 'schema' }>;

/** The heavy columns of a table, by its name: `HeavyColumn<'chats'>`. */
export type HeavyColumn<Name extends RowTable['name']> = Extract<RowTable, { name: Name }>['heavy'][number];

/** The heavy columns of every table that has some. */
export const HEAVY_COLUMNS: ReadonlyMap<string, readonly string[]> = new Map(
  ALL_TABLES.flatMap((table) => (table.kind === 'schema' && table.heavy.length > 0 ? [[table.name, table.heavy] as const] : [])),
);

type ColumnOf<D extends TableDefinition> = Extract<keyof z.infer<D['schema']>, string>;

/** A row's columns without the heavy ones, in the order of the schema. */
export function lightColumns<D extends TableDefinition>(table: D): Exclude<ColumnOf<D>, D['heavy'][number]>[] {
  const heavy = new Set<string>(table.heavy);
  return Object.keys(table.schema.shape).filter((column) => !heavy.has(column)) as Exclude<ColumnOf<D>, D['heavy'][number]>[];
}
