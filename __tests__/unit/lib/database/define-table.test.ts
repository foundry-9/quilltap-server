/**
 * The table registry's own rules (refactor 5.1, S3.P5). That its codecs are the
 * ones the repositories use is `table-registry-codecs.integration.test.ts`.
 */

import { z } from 'zod';
import { ALL_TABLES, defineRawTable, defineTable } from '@/lib/database/tables';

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
});
