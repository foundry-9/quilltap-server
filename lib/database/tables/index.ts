/**
 * The table registry: every table of the three databases, with its columns and
 * how each is stored. A new table is an entry here, in the file for its area;
 * `table-registry.test.ts` compares the registry with the schema snapshot.
 *
 * It is the one source of a column's codec. A repository is made with its
 * table's definition, and a collection asked for by name takes the codecs of
 * the definition {@link rowTable} finds, so a table's rows are read as values
 * from the first call on any backend. Nothing is registered at run time.
 *
 * A `userId` in `extraColumns` is the legacy owner column that no schema
 * declares any more (`lib/database/legacy-owner-columns.ts`).
 *
 * @module lib/database/tables
 */

import { CHARACTER_TABLES } from './characters';
import { CHAT_TABLES } from './chats';
import type { RepositoryDbTarget } from '../repositories/base.repository';
import { QueryTranslationError } from '../query-translation-error';
import type { AnyTableDefinition, TableDefinition } from './define-table';
import { HELP_TABLES } from './help';
import { JOB_TABLES } from './jobs';
import { LLM_LOG_TABLES } from './llm-logs';
import { MEMORY_TABLES } from './memory';
import { MOUNT_INDEX_TABLES } from './mount-index';
import { SETTINGS_TABLES } from './settings';

export { defineRawTable, defineTable } from './define-table';
export type { AnyTableDefinition, RawTableDefinition, TableCodecs, TableDefinition } from './define-table';

const TABLES = [
  ...CHAT_TABLES,
  ...CHARACTER_TABLES,
  ...MEMORY_TABLES,
  ...JOB_TABLES,
  ...SETTINGS_TABLES,
  ...HELP_TABLES,
  ...MOUNT_INDEX_TABLES,
  ...LLM_LOG_TABLES,
] as const;

/** A table of the registry, with its own name and heavy columns in its type. */
export type RegisteredTable = (typeof TABLES)[number];

export const ALL_TABLES: readonly AnyTableDefinition[] = TABLES;

/** Every table by `<database>.<name>`. */
const TABLES_BY_KEY: ReadonlyMap<string, AnyTableDefinition> = new Map(
  ALL_TABLES.map((table) => [`${table.database}.${table.name}`, table]),
);

/**
 * The definition a table's rows are read and written by. A table the registry
 * does not have in that database, or has without a row schema, is refused: a
 * collection of it would have no codecs and answer stored text for values. The
 * error is one that `safeQuery` never turns into a fallback.
 */
export function rowTable(database: RepositoryDbTarget, name: string): TableDefinition {
  const table = TABLES_BY_KEY.get(`${database}.${name}`);
  if (!table) {
    throw new QueryTranslationError(`Table "${name}" is not registered in the ${database} database (lib/database/tables/)`);
  }
  if (table.kind !== 'schema') {
    throw new QueryTranslationError(`Table "${name}" has no row schema: only raw SQL reads and writes it`);
  }
  return table;
}
