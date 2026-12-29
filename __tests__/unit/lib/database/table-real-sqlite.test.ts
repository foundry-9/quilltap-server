/**
 * The table layer (refactor 5.1, S3.P10) on real SQLite: every method and
 * operator, what a filter is refused for, and a stored column that cannot be
 * read. The operators run on a table made here that has a column of every
 * codec kind; the round trips and the statements run on the shipped schema.
 */

import path from 'path';
import type { Database as DatabaseType } from 'better-sqlite3';
import { z } from 'zod';

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  logger.child = () => logger;
  return { logger };
});

import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { INLINE_IN_LIST_LIMIT } from '@/lib/database/backends/sqlite/in-list';
import { QueryTranslationError } from '@/lib/database/query-translation-error';
import { safeQuery } from '@/lib/database/repositories/safe-query';
import { isInvalidRowError, isUnreadableError, UnreadableColumnError } from '@/lib/database/repository-errors';
import { classifyDatabaseError } from '@/lib/database/sqlite-errors';
import { ALL_ROWS, openTable, readTable, whereSql, type Table, type Where } from '@/lib/database/table';
import { ALL_TABLES, defineTable } from '@/lib/database/tables';
import { chatDisguiseTimeline, chats } from '@/lib/database/tables/chats';
import { heldMail } from '@/lib/database/tables/characters';
import { llmLogs } from '@/lib/database/tables/llm-logs';
import { tags as tagsTable } from '@/lib/database/tables/settings';
import { isCompressedTextBlob } from '@/lib/database/text-compression';
import { EMBEDDING_DTYPE_F16, float32ToBlob, float32ToBlobRaw, float32ToQuantized } from '@/lib/embedding/float32-conversion';
import { logger } from '@/lib/logger';
import snapshotJson from '@/migrations/bootstrap/current-schema.generated.json';
import { applySchema, type InstanceDatabase, type SchemaSnapshot } from '@/migrations/bootstrap/schema-snapshot';

// The bare name is mocked in the unit suite; this is the real driver.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3')) as new (file: string) => DatabaseType;

const PilotSchema = z.object({ pilotId: z.string(), licensed: z.boolean().optional(), berth: z.number().nullable().optional() });

const HarborSchema = z.object({
  id: z.string(),
  name: z.string(),
  depth: z.number().nullable().optional(),
  visits: z.number().optional(),
  open: z.boolean().optional(),
  lit: z.union([z.boolean(), z.number()]).optional(),
  tags: z.array(z.string()).default([]),
  /** Named like a column of `json_each`, which a bare name would be taken for. */
  parent: z.array(z.string()).default([]),
  pilots: z.array(PilotSchema).default([]),
  chart: z.record(z.string(), z.unknown()).nullable().optional(),
  logbook: z.string().nullable().optional(),
  manifest: z.record(z.string(), z.unknown()).optional(),
  vector: z.instanceof(Float32Array).nullable().optional(),
  master: z.string().nullable(),
});
type Harbor = z.infer<typeof HarborSchema>;

const harbors = defineTable({
  name: 'harbors',
  database: 'main',
  schema: HarborSchema,
  blob: ['vector'],
  compressed: ['logbook', 'manifest'],
  booleans: ['lit'],
  extraColumns: ['context'],
});

const harbor = (id: string, more: Partial<Harbor> = {}): Harbor =>
  ({ id, name: `Port ${id}`, tags: [], parent: [], pilots: [], master: null, ...more });

let db: DatabaseType;
let table: Table<Harbor>;

beforeEach(() => {
  jest.clearAllMocks();
  db = new Database(':memory:');
  db.exec(`CREATE TABLE harbors (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, depth REAL, visits INTEGER DEFAULT 7, open INTEGER, lit INTEGER,
    tags TEXT, parent TEXT, pilots TEXT, chart TEXT, logbook TEXT, manifest TEXT, vector BLOB, master TEXT, context TEXT)`);
  table = openTable(harbors, () => db);
});
afterEach(() => { db.close(); });

const ids = (where: Where<Harbor> | typeof ALL_ROWS): string[] =>
  table.select(where, { columns: ['id'], orderBy: { id: 'asc' } }).map(({ id }) => id);
const stored = (id: string, column: string): unknown =>
  (db.prepare(`SELECT "${column}" AS v FROM harbors WHERE id = ?`).get(id) as { v: unknown } | undefined)?.v;
const damage = (id: string, column: string, value: unknown): void => {
  db.prepare(`UPDATE harbors SET "${column}" = ? WHERE id = ?`).run(value, id);
};
/** A filter that the compiler refuses, as a cast lets one through. */
const loose = (where: unknown): Where<Harbor> => where as Where<Harbor>;

/** The refusal names the table and the column, and never the value. */
function expectRefused(run: () => unknown, ...words: string[]): void {
  let caught: unknown;
  try { run(); } catch (error) { caught = error; }
  expect(caught).toBeInstanceOf(QueryTranslationError);
  for (const word of words) expect((caught as Error).message).toContain(word);
}

const LONG = 'The tide tables were drawn up again. '.repeat(60);

describe('a row of every codec kind', () => {
  const whole = harbor('a', {
    depth: 12.5, visits: 0, open: true, lit: false,
    tags: ['lit', 'deep'], parent: ['north'], pilots: [{ pilotId: 'p1', licensed: true, berth: null }],
    chart: { sheet: 3, notes: ['reef', null] }, logbook: LONG, manifest: { crates: LONG },
    vector: new Float32Array([1, 0, -1]), master: 'Odalys',
  });

  it('comes back as it went in, and is stored by its codecs', () => {
    table.insert(whole);
    const row = table.get('a')!;
    expect({ ...row, vector: undefined }).toEqual({ ...whole, vector: undefined });
    expect(Array.from(row.vector!)).toEqual([1, 0, -1]);
    expect(stored('a', 'open')).toBe(1);
    expect(stored('a', 'lit')).toBe(0);
    expect(stored('a', 'tags')).toBe('["lit","deep"]');
    expect(isCompressedTextBlob(stored('a', 'logbook'))).toBe(true);
    expect(isCompressedTextBlob(stored('a', 'manifest'))).toBe(true);
    expect(Buffer.isBuffer(stored('a', 'vector'))).toBe(true);
    expect(table.select({})).toEqual([row]);
    expect(table.getStored('a')).toEqual({ row, unreadable: [] });
  });

  it('an update stores a value the way an insert does', () => {
    table.insert(harbor('a'));
    const { id: _id, ...set } = whole;
    expect(table.updateById('a', set)).toBe(true);
    table.insert({ ...whole, id: 'b' });
    const raw = db.prepare('SELECT * FROM harbors ORDER BY id').all() as Record<string, unknown>[];
    expect({ ...raw[0], id: 'b' }).toEqual(raw[1]);
  });

  it('NULL is what the schema takes for nothing: null where undefined does not fit, else undefined', () => {
    table.insert(harbor('a', { depth: null }));
    const row = table.get('a')!;
    expect(row.master).toBeNull();
    expect(row.depth).toBeUndefined();
    expect(HarborSchema.safeParse(row).success).toBe(true);
  });

  it('empty is not nothing where the two differ', () => {
    table.insert(harbor('a', { name: '', logbook: '', tags: [], chart: {}, vector: new Float32Array(0) }));
    expect(table.get('a')).toMatchObject({ name: '', logbook: '', tags: [], chart: {} });
    expect(stored('a', 'vector')).toBeNull();
  });

  it('reads what older rows hold: plain text in a compressed column, JSON text in a vector column, an empty JSON column', () => {
    table.insert(harbor('a'));
    damage('a', 'logbook', LONG);
    damage('a', 'manifest', '{"crates":2}');
    damage('a', 'vector', '{"0":0.5,"1":-0.5}');
    damage('a', 'tags', '');
    damage('a', 'chart', 'null');
    const row = table.get('a')!;
    expect(row).toMatchObject({ logbook: LONG, manifest: { crates: 2 } });
    expect(Array.from(row.vector!)).toEqual([0.5, -0.5]);
    expect(row.tags).toBeUndefined();
    expect(row.chart).toBeUndefined();
    damage('a', 'vector', float32ToBlobRaw([0.25, 2]));
    expect(Array.from(table.get('a')!.vector!)).toEqual([0.25, 2]);
    damage('a', 'logbook', Buffer.from('\uFEFFplain bytes'));
    expect(table.get('a')!.logbook).toBe('\uFEFFplain bytes');
  });

  it('leaves out the columns the schema does not have', () => {
    table.insert(harbor('a'));
    damage('a', 'context', 'retired');
    expect(table.get('a')).not.toHaveProperty('context');
    expect(ids(loose({ context: 'retired' }))).toEqual(['a']);
  });
});

describe('values a column could not give back', () => {
  it.each([
    ['name', ['a', 'list'], 'a list'],
    ['name', { an: 'object' }, 'an object'],
    ['name', Buffer.from('x'), 'bytes'],
    ['depth', Number.NaN, 'NaN'],
    ['open', 'yes', 'string'],
    ['logbook', 5, 'number'],
    ['vector', 'east', 'string'],
    ['vector', ['east'], 'a list'],
    ['chart', () => 1, 'function'],
  ])('%s refuses %p', (column, value, kind) => {
    expectRefused(() => table.insert(harbor('a', { [column]: value })), `"harbors"."${column}"`, kind);
    expect(table.count({})).toBe(0);
  });

  it('a column that is not there is refused in an insert, a set and a counter', () => {
    table.insert(harbor('a'));
    const stray = { dpeth: 3 } as Partial<Harbor>;
    expectRefused(() => table.insert(harbor('b', stray)), '"harbors"."dpeth"');
    expectRefused(() => table.updateById('a', stray), '"harbors"."dpeth"');
    expectRefused(() => table.updateById('a', { dpeth: undefined } as Partial<Harbor>), '"harbors"."dpeth"');
    expectRefused(() => table.increment('a', stray as never), '"harbors"."dpeth"');
  });
});

describe('insert and insertAll', () => {
  it('a key that is missing or undefined is left to the default of the column; null is stored', () => {
    expect(table.insertAll([
      harbor('a'),
      harbor('b', { visits: undefined }),
      harbor('c', { visits: null as never }),
    ])).toBe(3);
    expect(['a', 'b', 'c'].map((id) => stored(id, 'visits'))).toEqual([7, 7, null]);
  });

  it('binds by name when the rows have different keys, in any order', () => {
    const { name, ...rest } = harbor('b', { depth: 4 });
    table.insertAll([harbor('a', { open: true }), { depth: 9, ...harbor('c') }, { ...rest, name }]);
    expect(table.select({}, { columns: ['id', 'name', 'depth', 'open'], orderBy: { id: 'asc' } })).toEqual([
      { id: 'a', name: 'Port a', depth: undefined, open: true },
      { id: 'b', name: 'Port b', depth: 4, open: undefined },
      { id: 'c', name: 'Port c', depth: 9, open: undefined },
    ]);
  });

  it('no rows is no work, and many rows is one call', () => {
    expect(table.insertAll([])).toBe(0);
    expect(table.insertAll(Array.from({ length: 3000 }, (_, i) => harbor(`h${i}`)))).toBe(3000);
    expect(table.count(ALL_ROWS)).toBe(3000);
  });

  it('a row that is there already throws the driver\'s own error', () => {
    table.insert(harbor('a'));
    expect(() => table.insert(harbor('a'))).toThrow(expect.objectContaining({ code: 'SQLITE_CONSTRAINT_PRIMARYKEY' }));
  });
});

describe('updates', () => {
  beforeEach(() => { table.insertAll([harbor('a', { depth: 1, tags: ['x'] }), harbor('b', { depth: 1 }), harbor('c', { depth: 2 })]); });

  it('undefined leaves a column alone and null clears it', () => {
    expect(table.updateById('a', { name: 'Haven', depth: undefined, tags: null as never })).toBe(true);
    expect(stored('a', 'name')).toBe('Haven');
    expect(stored('a', 'depth')).toBe(1);
    expect(stored('a', 'tags')).toBeNull();
  });

  it('answers whether the row is there, also with nothing to write', () => {
    expect(table.updateById('a', {})).toBe(true);
    expect(table.updateById('z', {})).toBe(false);
    expect(table.updateById('z', { name: 'n' })).toBe(false);
    expect(table.updateWhere({ depth: 1 }, { name: undefined })).toBe(2);
  });

  it('updateWhere writes every match and counts them', () => {
    expect(table.updateWhere({ depth: 1 }, { open: false })).toBe(2);
    expect(ids({ open: false })).toEqual(['a', 'b']);
    expect(table.updateWhere(ALL_ROWS, { open: true })).toBe(3);
  });

  it('increment adds to counters, from 0 when one is NULL, and sets beside it', () => {
    expect(table.increment('a', { depth: 2.5, visits: -1 }, { name: 'Haven' })).toBe(true);
    expect(table.get('a')).toMatchObject({ depth: 3.5, visits: 6, name: 'Haven' });
    damage('a', 'visits', null);
    table.increment('a', { visits: 4 });
    expect(table.get('a')!.visits).toBe(4);
    expect(table.increment('z', { visits: 1 })).toBe(false);
    expect(table.get('b')!.visits).toBe(7);
  });

  it('increment refuses an amount that was forgotten, a column that is no counter, and one that is set as well', () => {
    expectRefused(() => table.increment('a', { visits: undefined }), '"harbors"."visits"');
    expectRefused(() => table.increment('a', { visits: Number.NaN }), '"harbors"."visits"', 'NaN');
    expectRefused(() => table.increment('a', { open: 1 } as never), '"harbors"."open"');
    expectRefused(() => table.increment('a', { tags: 1 } as never), '"harbors"."tags"');
    expectRefused(() => table.increment('a', { visits: 1 }, { visits: 5 }), '"harbors"."visits"');
    expect(table.get('a')!.visits).toBe(7);
  });

  it('deletes by id and by filter', () => {
    expect(table.deleteById('a')).toBe(true);
    expect(table.deleteById('a')).toBe(false);
    expect(table.deleteWhere({ depth: { $gt: 1 } })).toBe(1);
    expect(ids({})).toEqual(['b']);
    expect(table.deleteWhere(ALL_ROWS)).toBe(1);
  });

  it('an id that is not text is refused, not read as a test of other rows', () => {
    for (const id of [undefined, null, 5, { $ne: 'a' }, ['a']] as never[]) {
      expectRefused(() => table.get(id), '"harbors"');
      expectRefused(() => table.getStored(id), '"harbors"');
      expectRefused(() => table.updateById(id, { name: 'n' }), '"harbors"');
      expectRefused(() => table.increment(id, { visits: 1 }), '"harbors"');
      expectRefused(() => table.deleteById(id), '"harbors"');
    }
    expect(table.count({ name: 'n' })).toBe(0);
    expect(table.count({})).toBe(3);
  });
});

describe('operators', () => {
  beforeEach(() => {
    table.insertAll([
      harbor('a', { depth: 1, name: '100% Quay', open: true, tags: ['lit', 'a_b'], pilots: [{ pilotId: 'p1', licensed: true, berth: 2 }, { pilotId: 'p2', licensed: false }] }),
      harbor('b', { depth: 2, name: 'Quay 100', open: false, tags: ['deep'], pilots: [{ pilotId: 'p2', licensed: true, berth: 3 }] }),
      harbor('c', { depth: null, name: 'Mole', tags: [], parent: ['lit'] }),
      harbor('d', { depth: 4, name: 'mole end', tags: null as never, pilots: null as never }),
    ]);
  });

  it.each<[string, Where<Harbor>, string]>([
    ['a value', { depth: 2 }, 'b'],
    ['true', { open: true }, 'a'],
    ['false is not NULL', { open: false }, 'b'],
    ['null', { depth: null }, 'c'],
    ['several columns', { depth: { $gt: 0 }, open: true }, 'a'],
    ['$in', { depth: { $in: [1, 4] } }, 'ad'],
    ['$in with null', { depth: { $in: [1, null] } }, 'ac'],
    ['$in with only null', { depth: { $in: [null] } }, 'c'],
    ['$in of nothing', { depth: { $in: [] } }, ''],
    ['$nin keeps NULL', { depth: { $nin: [1] } }, 'bcd'],
    ['$nin with null', { depth: { $nin: [1, null] } }, 'bd'],
    ['$nin with only null', { depth: { $nin: [null] } }, 'abd'],
    ['$nin of nothing', { depth: { $nin: [] } }, 'abcd'],
    ['$ne keeps NULL', { depth: { $ne: 1 } }, 'bcd'],
    ['$ne null', { depth: { $ne: null } }, 'abd'],
    ['$lt', { depth: { $lt: 2 } }, 'a'],
    ['$lte', { depth: { $lte: 2 } }, 'ab'],
    ['$gt', { depth: { $gt: 2 } }, 'd'],
    ['$gte', { depth: { $gte: 2 } }, 'bd'],
    ['two tests of one column', { depth: { $gte: 2, $lt: 4 } }, 'b'],
    ['$exists', { depth: { $exists: true } }, 'abd'],
    ['$exists false', { depth: { $exists: false } }, 'c'],
    ['$contains takes % literally', { name: { $contains: '0% q' } }, 'a'],
    ['$contains in either case', { name: { $contains: 'MOLE' } }, 'cd'],
    ['$contains in a list takes _ literally', { tags: { $contains: 'A_' } }, 'a'],
    ['null of a list column', { tags: null }, 'd'],
    ['$ne null of a list column', { tags: { $ne: null } }, 'abc'],
    ['$exists of a list column', { tags: { $exists: true } }, 'abc'],
    ['$exists of an encoded column', { logbook: { $exists: false }, vector: null }, 'abcd'],
    ['$hasAny', { tags: { $hasAny: ['deep', 'lit'] } }, 'ab'],
    ['$hasAny of nothing', { tags: { $hasAny: [] } }, ''],
    ['$hasAny on a column named like one of json_each', { parent: { $hasAny: ['lit'] } }, 'c'],
    ['$hasMatch', { pilots: { $hasMatch: { pilotId: 'p2' } } }, 'ab'],
    ['$hasMatch with a list', { pilots: { $hasMatch: { pilotId: ['p1', 'p9'] } } }, 'a'],
    ['$hasMatch of nothing', { pilots: { $hasMatch: { pilotId: [] } } }, ''],
    ['$hasMatch asks one item for every field', { pilots: { $hasMatch: { pilotId: 'p2', licensed: true } } }, 'b'],
    ['$or', { $or: [{ depth: 1 }, { name: 'Mole' }] }, 'ac'],
    ['$or beside a column', { $or: [{ depth: 1 }, { depth: 2 }], open: false }, 'b'],
    ['$or of nothing', { $or: [] }, ''],
    ['$or inside $or', { $or: [{ $or: [{ depth: 4 }] }, { depth: 2 }] }, 'bd'],
    ['$sql', { $sql: whereSql('"depth" * 2 = ?', [8]) }, 'd'],
    ['$sql beside a column keeps its own OR', { open: true, $sql: whereSql('"depth" = 1 OR "depth" = 4') }, 'a'],
    ['two $sql', { $sql: [whereSql('"depth" > 1'), whereSql('"depth" < ?', [3])] }, 'b'],
    ['$sql in $or', { $or: [{ $sql: whereSql(`json_extract("pilots", '$[0].pilotId') = ?`, ['p1']) }, { depth: 4 }] }, 'ad'],
    ['no test', {}, 'abcd'],
  ])('%s', (_name, where, expected) => {
    expect(ids(where).join('')).toBe(expected);
    expect(table.count(where)).toBe(expected.length);
  });

  it('a write by filter finds the rows a read does', () => {
    expect(table.updateWhere({ tags: { $hasAny: ['lit'] } }, { depth: 9 })).toBe(1);
    expect(table.deleteWhere({ pilots: { $hasMatch: { pilotId: 'p2' } } })).toBe(2);
    expect(ids({})).toEqual(['c', 'd']);
  });

  it('a list longer than SQLite binds one by one', () => {
    const many = Array.from({ length: 40_000 }, (_, i) => `x${i}`);
    expect(many.length).toBeGreaterThan(INLINE_IN_LIST_LIMIT);
    expect(ids({ id: { $in: [...many, 'a'] } })).toEqual(['a']);
    expect(ids({ id: { $nin: [...many, 'a'] } })).toEqual(['b', 'c', 'd']);
    expect(ids({ tags: { $hasAny: [...many, 'lit'] } })).toEqual(['a']);
  });
});

describe('filters that would be answered wrongly are refused', () => {
  beforeEach(() => { table.insertAll([harbor('a', { tags: ['lit'], depth: 1 }), harbor('b')]); });

  const refusedTests: [string, unknown, string][] = [
    // Coordinator's note 1: a value against a JSON column.
    ['a value against a list column', { tags: 'lit' }, '"harbors"."tags"'],
    ['$eq, which is written as the value', { tags: { $eq: 'lit' } }, '$eq'],
    ['$ne against a list column', { tags: { $ne: 'lit' } }, '"harbors"."tags"'],
    ['$in against a list column', { tags: { $in: ['lit'] } }, '"harbors"."tags"'],
    ['$nin against a list column', { tags: { $nin: ['lit'] } }, '"harbors"."tags"'],
    ['$gt against a list column', { tags: { $gt: 'lit' } }, '"harbors"."tags"'],
    ['a value against a JSON column', { chart: 'x' }, '"harbors"."chart"'],
    ['$ne against a JSON column', { chart: { $ne: 'x' } }, '"harbors"."chart"'],
    ['$contains against a JSON column that is no list', { chart: { $contains: 'x' } }, '"harbors"."chart"'],
    // Note 2: null in a list that is looked up.
    ['null in $hasAny', { tags: { $hasAny: ['lit', null] } }, '$hasAny'],
    ['null in $hasMatch', { pilots: { $hasMatch: { pilotId: ['p1', null] } } }, '$hasMatch'],
    ['null for a field of $hasMatch', { pilots: { $hasMatch: { pilotId: null } } }, '$hasMatch'],
    // Note 4: null has no order.
    ['$gt null', { depth: { $gt: null } }, '"harbors"."depth"'],
    ['$gte null', { depth: { $gte: null } }, '"harbors"."depth"'],
    ['$lt null', { depth: { $lt: null } }, '"harbors"."depth"'],
    ['$lte null', { depth: { $lte: null } }, '"harbors"."depth"'],
    // undefined, at any depth.
    ['undefined', { depth: undefined }, '"harbors"."depth"'],
    ['undefined for an operator', { depth: { $ne: undefined } }, '"harbors"."depth"'],
    ['undefined in a list', { depth: { $in: [1, undefined] } }, '"harbors"."depth"'],
    ['undefined in $hasAny', { tags: { $hasAny: [undefined] } }, '"harbors"."tags"'],
    ['undefined in $hasMatch', { pilots: { $hasMatch: { pilotId: undefined } } }, '"harbors"."pilots"'],
    ['undefined in $or', { $or: [{ depth: undefined }] }, '"harbors"."depth"'],
    ['undefined for $or', { $or: undefined }, '$or'],
    ['undefined for $sql', { $sql: undefined }, '$sql'],
    ['undefined as a branch', { $or: [undefined] }, '"harbors"'],
    // No filter at all.
    ['no filter', undefined, '"harbors"'],
    ['null as the filter', null, '"harbors"'],
    ['a list as the filter', [], '"harbors"'],
    ['a Map as the filter', new Map([['depth', 1]]), '"harbors"'],
    ['a fragment that is not under $sql', whereSql('1 = 1'), '"harbors"'],
    // Shapes with two readings.
    ['a test with no operator', { depth: {} }, '"harbors"."depth"'],
    ['a list as the value', { depth: [1] }, '"harbors"."depth"'],
    ['an empty list as the value', { tags: [] }, '"harbors"."tags"'],
    ['a Date', { name: new Date(0) }, 'a Date'],
    ['a Date in a list', { name: { $in: [new Date(0)] } }, 'a Date'],
    ['NaN', { depth: Number.NaN }, 'NaN'],
    ['$in without a list', { depth: { $in: 1 } }, '$in'],
    ['$exists without true or false', { depth: { $exists: 1 } }, '$exists'],
    ['$contains without text', { name: { $contains: 5 } }, '$contains'],
    ['$hasAny on a column that is no list', { chart: { $hasAny: ['x'] } }, '$hasAny'],
    ['$hasAny without a list', { tags: { $hasAny: 'lit' } }, '$hasAny'],
    ['$hasMatch with no field', { pilots: { $hasMatch: {} } }, '$hasMatch'],
    ['a field that is not a column', { dpeth: 1 }, '"harbors"."dpeth"'],
    ['a name from the prototype', { constructor: 1 }, '"harbors"."constructor"'],
    ['a dotted path', { 'pilots.pilotId': 'p1' }, '"harbors"."pilots.pilotId"'],
    ['an operator that is not there', { depth: { $like: '1%' } }, '$like'],
    ['a name that every object has', { depth: { toString: 1 } }, 'toString'],
    ['an operator for a column in place of the filter', { $gt: 1 }, '$gt'],
    ['a value against a compressed column', { logbook: 'x' }, '"harbors"."logbook"'],
    ['$contains against a compressed column', { logbook: { $contains: 'x' } }, '"harbors"."logbook"'],
    ['a value against a vector', { vector: 'x' }, '"harbors"."vector"'],
    ['text under $sql', { $sql: '1 = 1' }, '$sql'],
    ['an empty list under $sql', { $sql: [] }, '$sql'],
  ];

  it.each(refusedTests)('%s', (_name, where, word) => {
    expectRefused(() => table.select(loose(where)), word);
    expectRefused(() => table.count(loose(where)), word);
    expectRefused(() => table.updateWhere(loose(where), { name: 'gone' }), word);
    expectRefused(() => table.updateWhere(loose(where), {}), word);
    expectRefused(() => table.deleteWhere(loose(where)), word);
    expect(table.count({})).toBe(2);
    expect(table.count({ name: 'gone' })).toBe(0);
  });

  it.each<[string, Where<Harbor>]>([
    ['{}', {}],
    ['$nin of nothing', { id: { $nin: [] } }],
    ['a branch of $or that is empty', { $or: [{ depth: 1 }, {}] }],
  ])('a write that every row meets has to say ALL_ROWS: %s', (_name, where) => {
    expectRefused(() => table.updateWhere(where, { name: 'gone' }), 'ALL_ROWS');
    expectRefused(() => table.updateWhere(where, {}), 'ALL_ROWS');
    expectRefused(() => table.deleteWhere(where), 'ALL_ROWS');
    expect(ids(where)).toEqual(['a', 'b']);
  });

  it('beside a real test, $nin of nothing is no obstacle', () => {
    expect(table.deleteWhere({ depth: 1, id: { $nin: [] } })).toBe(1);
  });

  it('whereSql refuses no condition and a parameter that is not one value', () => {
    expectRefused(() => whereSql(' '));
    expectRefused(() => whereSql('"depth" = ?', [undefined as never]), 'Parameter 1');
    expectRefused(() => whereSql('"depth" = ?', [null as never]), 'Parameter 1');
  });

  it('no repository fallback hides a refusal', async () => {
    await expect(safeQuery(async () => table.select(loose({ depth: undefined })), 'Error listing harbors', {}, []))
      .rejects.toBeInstanceOf(QueryTranslationError);
  });
});

describe('order, limit and offset', () => {
  beforeEach(() => { table.insertAll(['c', 'a', 'd', 'b'].map((id) => harbor(id, { depth: id < 'c' ? 1 : 2 }))); });
  const page = (options: object): string => table.select({}, { columns: ['id'], ...options }).map(({ id }) => id).join('');

  it('sorts by each column in turn', () => {
    expect(page({ orderBy: { depth: 'desc', id: 'asc' } })).toBe('cdab');
    expect(page({ orderBy: { id: 'desc' } })).toBe('dcba');
    expect(page({ orderBy: {} })).toHaveLength(4);
  });

  it('a limit of 0 is no row, and an offset needs no limit', () => {
    const orderBy = { id: 'asc' };
    expect(page({ orderBy, limit: 0 })).toBe('');
    expect(page({ orderBy, limit: 2 })).toBe('ab');
    expect(page({ orderBy, limit: 2, offset: 1 })).toBe('bc');
    expect(page({ orderBy, offset: 3 })).toBe('d');
    expect(page({ orderBy, offset: 9 })).toBe('');
    expect(page({ orderBy, limit: undefined, offset: undefined })).toBe('abcd');
  });

  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '2', null])('refuses %p as a limit or an offset', (value) => {
    expectRefused(() => page({ limit: value }), 'limit', '"harbors"');
    expectRefused(() => page({ offset: value }), 'offset', '"harbors"');
  });

  it('refuses an order that is no order', () => {
    expectRefused(() => page({ orderBy: { dpeth: 'asc' } }), '"harbors"."dpeth"');
    expectRefused(() => page({ orderBy: { id: undefined } }), '"harbors"."id"');
    expectRefused(() => page({ orderBy: { id: 'ASC; DROP' } }), '"harbors"."id"');
    expectRefused(() => page({ orderBy: { logbook: 'asc' } }), '"harbors"."logbook"');
  });

  it('refuses a select of no column or of one that is not there', () => {
    expectRefused(() => page({ columns: [] }), '"harbors"');
    expectRefused(() => page({ columns: ['dpeth'] }), '"harbors"."dpeth"');
  });
});

describe('a stored column that cannot be read', () => {
  const badText = (): Buffer => Buffer.concat([Buffer.from([0x51, 0x01, 0x01]), Buffer.from('tar and rope')]);
  const bearings = Float32Array.from({ length: 1536 }, (_, i) => Math.sin(i + 1));
  /** The length is one that raw floats could have, so only the header tells. */
  const asLongAsFloats = (bytes: Buffer): Buffer => {
    if (bytes.byteLength % 4 !== 0) throw new Error(`the case is wrong: ${bytes.byteLength} bytes`);
    return bytes;
  };

  beforeEach(() => {
    table.insertAll([harbor('a'), harbor('b', { depth: 3, tags: ['lit'], logbook: LONG }), harbor('c')]);
  });

  it.each<[string, string, () => unknown]>([
    ['corrupt JSON', 'chart', () => '{"secret": '],
    ['corrupt compressed text', 'logbook', badText],
    ['compressed text that was cut off', 'logbook', () => (stored('b', 'logbook') as Buffer).subarray(0, 12)],
    ['bytes that are no text', 'logbook', () => Buffer.from([0x51, 0x02, 0xff, 0xfe])],
    ['corrupt JSON under a compressed column', 'manifest', () => '{"secret": '],
    ['a vector of a broken length', 'vector', () => Buffer.from([1, 2, 3])],
    ['a vector that was cut off', 'vector', () => asLongAsFloats(float32ToBlob(bearings).subarray(0, -3))],
    ['a vector that was cut off in its header', 'vector', () => asLongAsFloats(float32ToBlob(bearings).subarray(0, 4))],
    ['a vector with bytes after its end', 'vector', () => asLongAsFloats(Buffer.concat([float32ToBlob(bearings), Buffer.alloc(1)]))],
    ['a half-precision vector that was cut off', 'vector', () => asLongAsFloats(float32ToQuantized(bearings, EMBEDDING_DTYPE_F16).subarray(0, -3))],
    ['text that is no vector', 'vector', () => 'secret'],
    ['text in a boolean column', 'open', () => 'secret'],
    ['bytes in a text column', 'name', () => Buffer.from('secret')],
    ['bytes in a JSON column', 'tags', () => Buffer.from('["secret"]')],
  ])('%s', (_name, column, value) => {
    damage('b', column, value());

    let thrown: unknown;
    try { table.get('b'); } catch (error) { thrown = error; }
    expect(thrown).toBeInstanceOf(UnreadableColumnError);
    expect(thrown).toMatchObject({ code: 'INVALID_ROW', collection: 'harbors', column, id: 'b', name: 'UnreadableColumnError' });
    expect(isUnreadableError(thrown) && isInvalidRowError(thrown)).toBe(true);
    expect((thrown as UnreadableColumnError).issues).toEqual([expect.stringMatching(new RegExp(`^${column}: `))]);
    // The value is in neither the error nor the log.
    expect(`${(thrown as Error).message} ${JSON.stringify(thrown)} ${(thrown as Error).cause}`).not.toMatch(/secret|tar and rope/);
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(jest.mocked(logger.error).mock.calls)).not.toMatch(/secret|tar and rope/);

    // A list throws, or leaves the row out and says which.
    expect(() => table.select({})).toThrow(UnreadableColumnError);
    const left: UnreadableColumnError[] = [];
    jest.mocked(logger.error).mockClear();
    const rows = table.select({}, { orderBy: { id: 'asc' }, onUnreadable: (error) => left.push(error) });
    expect(rows.map(({ id }) => id)).toEqual(['a', 'c']);
    expect(left.map((error) => [error.id, error.column])).toEqual([['b', column]]);
    expect(logger.error).not.toHaveBeenCalled();

    // The rest of the row can be had, for a patch that replaces the column.
    const kept = table.getStored('b')!;
    expect(kept.row).not.toHaveProperty(column);
    expect(kept.row).toMatchObject({ id: 'b', depth: 3 });
    expect(kept.unreadable.map((error) => error.column)).toEqual([column]);

    // A select that does not name it is not harmed by it.
    expect(table.select({}, { columns: ['id', 'depth'] })).toHaveLength(3);
  });

  it('a row with two damaged columns is left out once, and getStored names both', () => {
    damage('b', 'chart', '{');
    damage('b', 'logbook', badText());
    const onUnreadable = jest.fn();
    expect(table.select({}, { onUnreadable })).toHaveLength(2);
    expect(onUnreadable).toHaveBeenCalledTimes(1);
    expect(table.getStored('b')!.unreadable.map(({ column }) => column)).toEqual(['chart', 'logbook']);
    expect(table.getStored('z')).toBeNull();
  });

  it('names the row although its id was not asked for', () => {
    damage('b', 'chart', '{');
    const onUnreadable = jest.fn();
    const rows = table.select({}, { columns: ['chart'], onUnreadable });
    expect(rows).toEqual([{ chart: undefined }, { chart: undefined }]);
    expect(onUnreadable).toHaveBeenCalledWith(expect.objectContaining({ id: 'b', column: 'chart' }));
  });

  it('a damaged list does not fail a filter that looks inside the others, and is reported', () => {
    damage('a', 'tags', '["lit"');
    const where: Where<Harbor> = { tags: { $hasAny: ['lit'] } };
    const onUnreadable = jest.fn();
    expect(table.select(where, { columns: ['id'], onUnreadable })).toEqual([{ id: 'b' }]);
    expect(onUnreadable.mock.calls.map(([error]) => [error.id, error.column])).toEqual([['a', 'tags']]);
    expect(() => table.select(where, { columns: ['id'] })).toThrow(UnreadableColumnError);
    // Rows that the rest of the filter rules out are not reported.
    expect(table.select({ ...where, depth: 3 }, { columns: ['id'] })).toEqual([{ id: 'b' }]);
  });

  it('a count or a write whose filter meets a damaged list fails, and nothing is written', () => {
    damage('a', 'tags', '["lit"');
    const where: Where<Harbor> = { tags: { $hasAny: ['lit'] } };
    for (const run of [() => table.count(where), () => table.updateWhere(where, { name: 'gone' }), () => table.deleteWhere(where)]) {
      let thrown: unknown;
      try { run(); } catch (error) { thrown = error; }
      expect(classifyDatabaseError(thrown)).toBe('environment');
    }
    expect(table.count({})).toBe(3);
    expect(table.count({ name: 'gone' })).toBe(0);
  });

  it('an empty list column is no damage to a filter', () => {
    damage('a', 'tags', '');
    expect(ids({ tags: { $hasAny: ['lit'] } })).toEqual(['b']);
    expect(table.count({ tags: { $hasAny: ['lit'] } })).toBe(1);
  });
});

describe('the shipped tables', () => {
  const snapshot = snapshotJson as SchemaSnapshot;
  const shipped = {} as Record<InstanceDatabase, DatabaseType>;

  beforeAll(() => {
    for (const name of Object.keys(snapshot.databases) as InstanceDatabase[]) {
      shipped[name] = new Database(':memory:');
      shipped[name].pragma('foreign_keys = OFF');
      applySchema(shipped[name], snapshot.databases[name]);
    }
  });
  afterAll(() => { for (const one of Object.values(shipped)) one.close(); });

  it('each can be read, counted and written by its definition', () => {
    let seen = 0;
    for (const definition of ALL_TABLES) {
      if (definition.kind !== 'schema') continue;
      const one = openTable(definition, () => shipped[definition.database]);
      expect(one.select({})).toEqual([]);
      expect(one.count(ALL_ROWS)).toBe(0);
      expect(one.get('nobody')).toBeNull();
      expect(one.deleteById('nobody')).toBe(false);
      seen += 1;
    }
    expect(seen).toBeGreaterThanOrEqual(50);
  });

  const at = '2026-01-02T03:04:05.000Z';
  const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

  it('fills the legacy owner column of an insert, also over one that a row carries', () => {
    const table = openTable(tagsTable, () => shipped.main);
    const tag = { name: 'Lit', nameLower: 'lit', quickHide: false, createdAt: at, updatedAt: at };
    table.insertAll([{ id: id(1), ...tag }, { id: id(2), ...tag, name: 'Deep', nameLower: 'deep', userId: 'somebody' } as never]);
    expect(shipped.main.prepare('SELECT DISTINCT userId FROM tags').all()).toEqual([{ userId: SINGLE_USER_ID }]);
    expect(table.get(id(1))).toEqual({ id: id(1), ...tag, visualStyle: undefined });
  });

  it('gives back a nullable field, a word stored as JSON and a compressed JSON column', () => {
    const letters = openTable(heldMail, () => shipped.main);
    const letter = {
      id: id(3), disguiseId: 'd', disguiseName: 'The Ferryman', fromName: 'Odalys', fromPostalId: 'o',
      sentAt: at, body: 'Come at once.', inReplyTo: null, createdAt: at,
    };
    letters.insert(letter);
    expect(heldMail.schema.parse(letters.get(id(3)))).toEqual(letter);

    const ledger = openTable(chatDisguiseTimeline, () => shipped.main);
    const columns = shipped.main.prepare(`PRAGMA table_info("chat_disguise_timeline")`).all() as Array<{ name: string; notnull: number }>;
    const row = Object.fromEntries(columns.filter((c) => c.notnull && c.name !== 'id').map((c) => [c.name, 'x']));
    ledger.insert({ ...row, id: id(4), knownTo: 'everyone' } as never);
    ledger.insert({ ...row, chatId: 'y', id: id(5), knownTo: ['seat'] } as never);
    expect(ledger.select({}, { columns: ['knownTo'], orderBy: { id: 'asc' } })).toEqual([{ knownTo: 'everyone' }, { knownTo: ['seat'] }]);

    const logs = openTable(llmLogs, () => shipped.llmLogs);
    const request = { messageCount: 1, messages: [{ role: 'user', content: LONG }] };
    logs.insert({ id: id(6), type: 'CHAT_MESSAGE', provider: 'p', modelName: 'm', request, response: {}, createdAt: at, updatedAt: at } as never);
    expect(logs.get(id(6))).toMatchObject({ request });
    expect(shipped.llmLogs.prepare('SELECT typeof(request) AS t, userId FROM llm_logs').get()).toEqual({ t: 'blob', userId: SINGLE_USER_ID });
  });

  it('a column outside the schema can be compared in SQL', () => {
    expect(readTable(chats, shipped.main).select({ $sql: whereSql('"openingState" = ?', ['running']) })).toEqual([]);
  });
});

/** Never run: each line is there for the compiler (`npm run typecheck:tests`). */
export function typeCases(): void {
  const reads = readTable(harbors, db);
  // @ts-expect-error an unknown column in a filter
  table.select({ dpeth: 1 });
  // @ts-expect-error an unknown column in $or
  table.select({ $or: [{ dpeth: 1 }] });
  // @ts-expect-error a value of another type
  table.select({ depth: 'deep' });
  // @ts-expect-error null has no order
  table.select({ depth: { $gt: null } });
  // @ts-expect-error a list column is not compared with a value
  table.select({ tags: 'lit' });
  // @ts-expect-error nor with $in
  table.select({ tags: { $in: ['lit'] } });
  // @ts-expect-error null in $hasAny
  table.select({ tags: { $hasAny: ['lit', null] } });
  // @ts-expect-error $hasAny is for a list of values
  table.select({ pilots: { $hasAny: ['p1'] } });
  // @ts-expect-error an unknown field of an item
  table.select({ pilots: { $hasMatch: { pilto: 'p1' } } });
  // @ts-expect-error a compressed JSON object is only tested for null
  table.select({ manifest: { $contains: 'x' } });
  // @ts-expect-error an unknown column in the order
  table.select({}, { orderBy: { dpeth: 'asc' } });
  // @ts-expect-error an unknown column in the select
  table.select({}, { columns: ['dpeth'] });
  // @ts-expect-error a column that was not selected
  void table.select({}, { columns: ['id'] })[0].name;
  // @ts-expect-error an unknown column in a set
  table.updateById('a', { dpeth: 1 });
  // @ts-expect-error a column that holds no number
  table.increment('a', { name: 1 });
  // @ts-expect-error a row without a required column
  table.insert({ id: 'a' });
  // @ts-expect-error a table for reads has no writes
  reads.deleteById('a');
}

describe('an order and a flag in SQL', () => {
  beforeEach(() => {
    table.insertAll([
      harbor('a', { name: 'North', depth: 4, tags: ['lit'] }),
      harbor('b', { name: 'South', depth: null }),
      harbor('c', { name: 'northwest', depth: 2 }),
    ]);
  });

  it('orders by an expression, with its values bound after those of the filter and before the page', () => {
    const rows = table.select(
      { name: { $ne: 'nowhere' }, tags: { $exists: true } },
      { columns: ['id'], orderBy: whereSql('COALESCE("depth", ?) DESC, "id" ASC', [3]), limit: 2, offset: 1 },
    );
    expect(rows).toEqual([{ id: 'b' }, { id: 'c' }]);
  });

  it('answers a flag as true or false beside the columns, also for a NULL', () => {
    const rows = table.select({ id: { $in: ['a', 'b', 'c'] } }, {
      columns: ['id'],
      flags: { northern: whereSql('"name" LIKE ?', ['north%']), deep: whereSql('"depth" > ?', [3]) },
      orderBy: { id: 'asc' },
    });
    const northern: boolean = rows[0].northern;
    expect(northern).toBe(true);
    expect(rows).toEqual([
      { id: 'a', northern: true, deep: true },
      { id: 'b', northern: false, deep: false },
      { id: 'c', northern: true, deep: false },
    ]);
  });

  it('refuses a flag that has the name of a column, or no plain name', () => {
    for (const flag of ['name', 'context', 'a" b']) {
      expectRefused(() => table.select({}, { columns: ['id'], flags: { [flag]: whereSql('1') } }), 'harbors', flag);
    }
    expectRefused(() => table.select({}, { columns: ['id'], flags: { deep: '1' as never } }), 'flags');
  });
});
