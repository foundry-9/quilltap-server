/**
 * How a table is declared: its name, its database, its columns, and how each
 * column is stored.
 *
 * A definition describes the stored row. Where a repository's entity is wider
 * than its row (`projects` and `groups` keep most fields in a vault), the
 * definition has the row's schema. The codecs are worked out when the module
 * loads, so there is no moment at which a table is known and its codecs are
 * not.
 *
 * The import of `RepositoryDbTarget` is a type, so nothing here loads a
 * repository.
 *
 * @module lib/database/tables/define-table
 */

import type { z } from 'zod';
import type { RepositoryDbTarget } from '../repositories/base.repository';
import { classifySchemaColumns } from '../schema-translator';

/** The columns whose stored form is not their value. A column with none is stored as it is. */
export interface TableCodecs {
  /** Stored as JSON text. */
  readonly json: readonly string[];
  /** The JSON columns that hold a list; each is in `json` too. */
  readonly arrays: readonly string[];
  /** Stored as 0 or 1. */
  readonly booleans: readonly string[];
  /** Embeddings, stored as raw bytes; a legacy one may still be JSON text. */
  readonly blobs: readonly string[];
  /** Text or JSON, stored compressed (`lib/database/text-compression.ts`). */
  readonly compressed: readonly string[];
}

/** A table whose rows have a schema. */
export interface TableDefinition<
  S extends z.ZodObject = z.ZodObject,
  DB extends RepositoryDbTarget = RepositoryDbTarget,
  Name extends string = string,
  Heavy extends string = string,
> {
  readonly kind: 'schema';
  readonly name: Name;
  readonly database: DB;
  /** The stored row. */
  readonly schema: S;
  /** Columns the table has and the schema leaves out. */
  readonly extraColumns: readonly string[];
  /** Every column: the schema's, then the extra ones. */
  readonly columns: readonly string[];
  /** The columns a list does not read unless it names them: `lib/database/heavy-columns.ts`. */
  readonly heavy: readonly Heavy[];
  readonly codecs: TableCodecs;
}

/** A table without a row schema, which only raw SQL reads and writes. */
export interface RawTableDefinition<DB extends RepositoryDbTarget = RepositoryDbTarget> {
  readonly kind: 'raw';
  readonly name: string;
  readonly database: DB;
  readonly columns: readonly string[];
}

export type AnyTableDefinition = TableDefinition | RawTableDefinition;

type ColumnOf<S extends z.ZodObject> = Extract<keyof z.infer<S>, string>;

/** Declare a table whose rows have a schema. A new one also joins its area's list. */
export function defineTable<
  S extends z.ZodObject,
  DB extends RepositoryDbTarget,
  const Name extends string,
  const Heavy extends ColumnOf<S> = never,
>(table: {
  name: Name;
  database: DB;
  schema: S;
  /** Embedding columns, stored as raw bytes. */
  blob?: readonly ColumnOf<S>[];
  /** Large columns, stored compressed. */
  compressed?: readonly ColumnOf<S>[];
  /**
   * JSON columns whose schema type does not say so, such as a union of a word
   * and a list. The plain JSON codec reads a stored NULL, a JSON `null` and
   * text that is not JSON as no value; a column that must keep them needs a
   * codec in its repository.
   */
  json?: readonly ColumnOf<S>[];
  /** Boolean columns whose schema type does not say so, such as a union of a boolean and a number. */
  booleans?: readonly ColumnOf<S>[];
  /**
   * Columns that cost more to read than the rest of the row: long text, vectors,
   * large JSON. Every `blob` and `compressed` column is one.
   */
  heavy?: readonly Heavy[];
  /**
   * Columns the schema leaves out on purpose, each with its reason in a
   * comment. A `userId` needs none: it is the legacy owner column that no
   * schema declares any more (`lib/database/legacy-owner-columns.ts`).
   */
  extraColumns?: readonly string[];
}): TableDefinition<S, DB, Name, Heavy> {
  const { name, database, schema, blob = [], compressed = [], json = [], booleans = [], heavy = [], extraColumns = [] } = table;
  const { jsonColumns, arrayColumns, booleanColumns } = classifySchemaColumns(name, schema);
  return {
    kind: 'schema',
    name,
    database,
    schema,
    extraColumns,
    columns: [...Object.keys(schema.shape), ...extraColumns],
    heavy,
    codecs: {
      json: [...jsonColumns, ...json],
      arrays: arrayColumns,
      booleans: [...booleanColumns, ...booleans],
      blobs: blob,
      compressed,
    },
  };
}

/** Declare a table that has no row schema. */
export function defineRawTable<DB extends RepositoryDbTarget>(table: {
  name: string;
  database: DB;
  columns: readonly string[];
}): RawTableDefinition<DB> {
  return { kind: 'raw', ...table };
}
