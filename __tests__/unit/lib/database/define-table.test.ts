/**
 * The table registry's own rules (refactor 5.1, S3.P5 and S3.P7). That rows are
 * read and written by its codecs is `table-codecs.integration.test.ts`.
 */

import { z } from 'zod';
import { isQueryTranslationError } from '@/lib/database/query-translation-error';
import { ALL_TABLES, defineRawTable, defineTable, rowTable } from '@/lib/database/tables';
import { chatMessages } from '@/lib/database/tables/chats';
import { defineFence } from '../../../helpers/fence';

const HarborSchema = z.object({
  id: z.string(),
  name: z.string().nullable().optional(),
  berths: z.array(z.string()).default([]),
  tides: z.record(z.string(), z.number()).nullable(),
  open: z.boolean(),
  lit: z.union([z.boolean(), z.number()]).optional(),
  chart: z.any(),
  pilots: z.union([z.literal('any'), z.array(z.string())]),
});

describe('defineTable', () => {
  it('works out the codecs from the schema and adds the ones it is told', () => {
    const harbors = defineTable({
      name: 'harbors',
      database: 'mountIndex',
      schema: HarborSchema,
      blob: ['chart'],
      compressed: ['name'],
      json: ['pilots'],
      booleans: ['lit'],
      extraColumns: ['userId'],
    });

    expect(harbors).toMatchObject({ kind: 'schema', name: 'harbors', database: 'mountIndex', extraColumns: ['userId'] });
    expect(harbors.schema).toBe(HarborSchema);
    expect(harbors.columns).toEqual(['id', 'name', 'berths', 'tides', 'open', 'lit', 'chart', 'pilots', 'userId']);
    expect(harbors.codecs).toEqual({
      json: ['berths', 'tides', 'pilots'],
      arrays: ['berths'],
      booleans: ['open', 'lit'],
      blobs: ['chart'],
      compressed: ['name'],
    });
  });

  it('takes only columns of the schema for a codec', () => {
    // @ts-expect-error no such column
    defineTable({ name: 'harbors', database: 'main', schema: HarborSchema, blob: ['chrat'] });
    // @ts-expect-error a column the schema leaves out has no codec
    defineTable({ name: 'harbors', database: 'main', schema: HarborSchema, booleans: ['userId'], extraColumns: ['userId'] });
    // @ts-expect-error no such database
    defineTable({ name: 'harbors', database: 'attic', schema: HarborSchema });
  });
});

describe('the registry', () => {
  it('has each table once', () => {
    const names = ALL_TABLES.map((table) => table.name);
    expect(names.length).toBeGreaterThanOrEqual(57);
    expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
  });

  it('names no column twice in a table', () => {
    const twice = ALL_TABLES.flatMap(({ name, columns }) =>
      columns.filter((column, i) => columns.indexOf(column) !== i).map((column) => `${name}.${column}`));
    expect(twice).toEqual([]);
  });

  it('keeps a table with no row schema as its columns', () => {
    expect(defineRawTable({ name: 'ledger', database: 'llmLogs', columns: ['key', 'value'] }))
      .toEqual({ kind: 'raw', name: 'ledger', database: 'llmLogs', columns: ['key', 'value'] });
  });

  it('finds the definition of a table by its database and name, and refuses any other', () => {
    expect(rowTable('main', 'chat_messages')).toBe(chatMessages);

    const refusal = (find: () => unknown): unknown => { try { return find(); } catch (error) { return error; } };
    for (const error of [
      refusal(() => rowTable('main', 'harbors')),
      refusal(() => rowTable('mountIndex', 'chat_messages')),
      refusal(() => rowTable('main', 'instance_settings')),
    ]) {
      // The kind `safeQuery` never answers with a fallback.
      expect(isQueryTranslationError(error)).toBe(true);
    }
  });
});

defineFence({
  name: 'collections made with columns of their own',
  door: '`collectionOf` (lib/database/backends/sqlite/backend.ts) with a definition from lib/database/tables/',
  roots: ['lib', 'server'],
  sees: ['lib/database/backends/sqlite/backend.ts', 'lib/database/repositories/dedicated-db.repository.ts'],
  find: [/new\s+SQLiteCollection\b/, /\bclassifySchemaColumns\s*\(/],
  allowed: {
    'lib/database/backends/sqlite/backend.ts#collectionOf': 'the door itself',
    'lib/database/schema-translator.ts#classifySchemaColumns': 'the function itself, declared',
    'lib/database/tables/define-table.ts#defineTable': 'works out the codecs of a definition',
  },
  catches: [
    "const harbors = new SQLiteCollection<Harbor>(db, 'harbors', ['berths']);",
    "const { jsonColumns } = classifySchemaColumns('harbors', HarborSchema);",
  ],
  passes: [
    'const harbors = collectionOf<Harbor>(db, table);',
    'const collection: SQLiteCollection<Harbor> = open();',
  ],
});
