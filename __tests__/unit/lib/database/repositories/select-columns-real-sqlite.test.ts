/**
 * `selectColumns` and `readInBatches` of the base repository (refactor 5.1,
 * S13.P15), on real SQLite: rows that hold the columns that were asked for, and
 * nothing read of the others.
 */

import path from 'path';
import type { Database as DatabaseType } from 'better-sqlite3';
import { z } from 'zod';

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() };
  mock.child.mockReturnValue(mock);
  return { logger: mock };
});

let mockDb: DatabaseType;

jest.mock('@/lib/database/manager', () => {
  const { generateDDL } = jest.requireActual('@/lib/database/schema-translator');
  return {
    ensureCollection: jest.fn(async (name: string, schema: z.ZodType) => {
      for (const sql of generateDDL(name, schema)) mockDb.exec(sql);
    }),
    rawQuery: jest.fn(async (sql: string, params: unknown[] = []) => mockDb.prepare(sql).all(...params)),
    // These reads go by the table and never by the collection.
    getDatabaseAsync: jest.fn(async () => ({ getCollection: () => ({}) })),
  };
});

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/client'),
  getRawDatabase: () => mockDb,
}));

import { logger } from '@/lib/logger';
import { AbstractBaseRepository } from '@/lib/database/repositories/base.repository';
import { ChatMessagesOps } from '@/lib/database/repositories/chats-messages.ops';
import { isLeftOutOfRoomText } from '@/lib/schemas/chat.types';
import type { ChatOpsContext } from '@/lib/database/repositories/chats-ops-context';
import type { SkippedRow } from '@/lib/database/repositories/every-row';
import type { ColumnName, SelectColumnsOptions } from '@/lib/database/repositories/select-columns';
import { QueryTranslationError } from '@/lib/database/query-translation-error';
import type { Where } from '@/lib/database/table';
import { defineTable } from '@/lib/database/tables';
import { textToBlob } from '@/lib/database/text-compression';
import { embeddingToBlob } from '@/lib/database/backends/sqlite/json-columns';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const WharfSchema = z.object({
  id: z.string(),
  name: z.string(),
  berths: z.number().min(0).default(3),
  open: z.boolean().default(true),
  tags: z.array(z.string()).default([]),
  chart: z.record(z.string(), z.unknown()).nullable().optional(),
  logbook: z.string().nullable().optional(),
  manifest: z.record(z.string(), z.unknown()).nullable().optional(),
  vector: z.instanceof(Float32Array).nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
type Wharf = z.infer<typeof WharfSchema>;

const wharves = defineTable({
  name: 'wharves',
  database: 'main',
  schema: WharfSchema,
  blob: ['vector'],
  compressed: ['logbook', 'manifest'],
  heavy: ['logbook', 'manifest', 'vector'],
  extraColumns: ['context'],
});

/** The two protected readers, in the open. */
class WharvesRepository extends AbstractBaseRepository<Wharf> {
  constructor() {
    super(wharves);
  }

  pick<K extends ColumnName<Wharf>>(columns: readonly K[], where: Where<Wharf> = {}, options?: SelectColumnsOptions<Wharf>) {
    return this.selectColumns(columns, where, options);
  }

  pages<K extends ColumnName<Wharf>>(
    columns: readonly K[],
    where: Where<Wharf> = {},
    options?: { batchSize?: number; onSkipped?: (row: SkippedRow) => void },
  ) {
    return this.readInBatches(columns, where, options);
  }
}

const DAY = '2026-01-01T00:00:00.000Z';
let repo: WharvesRepository;
let statements: string[];

function insert(id: string, row: Record<string, unknown> = {}): void {
  const whole: Record<string, unknown> = { id, name: `Wharf ${id}`, berths: 1, open: 1, tags: '[]', createdAt: DAY, updatedAt: DAY, ...row };
  const names = Object.keys(whole);
  mockDb.prepare(`INSERT INTO wharves (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`).run(...Object.values(whole));
}

const warnings = () => jest.mocked(logger.warn).mock.calls;

beforeEach(async () => {
  mockDb = new Database(':memory:');
  repo = new WharvesRepository();
  await repo.pick(['id']);
  jest.clearAllMocks();
  statements = [];
  const prepare = mockDb.prepare.bind(mockDb);
  jest.spyOn(mockDb, 'prepare').mockImplementation(((sql: string) => {
    if (/^SELECT/.test(sql)) statements.push(sql);
    return prepare(sql);
  }) as never);
});
afterEach(() => {
  jest.restoreAllMocks();
  mockDb.close();
});

describe('selectColumns', () => {
  it('decodes a column of every kind, and answers no other', async () => {
    insert('a', {
      open: 0, tags: '["deep"]', chart: '{"sheet":3}', logbook: textToBlob('Calm.'), manifest: textToBlob('{"crates":2}'),
      vector: embeddingToBlob([0.5, 0.25]),
    });

    const [row] = await repo.pick(['name', 'open', 'tags', 'chart', 'logbook', 'manifest', 'vector']);

    expect(Object.keys(row).sort()).toEqual(['chart', 'logbook', 'manifest', 'name', 'open', 'tags', 'vector']);
    expect(row).toMatchObject({ name: 'Wharf a', open: false, tags: ['deep'], chart: { sheet: 3 }, logbook: 'Calm.', manifest: { crates: 2 } });
    expect([...row.vector!].map((n) => Math.round(n * 100))).toEqual([50, 25]);
  });

  it('neither reads nor decodes what was not asked for, so damage there does no harm', async () => {
    insert('a', { logbook: Buffer.from([1, 2, 3]), vector: Buffer.from([1, 2, 3]), chart: '{', berths: -5 });

    expect(await repo.pick(['id', 'name'])).toEqual([{ id: 'a', name: 'Wharf a' }]);

    expect(statements).toHaveLength(1);
    expect(statements[0]).not.toMatch(/logbook|vector|chart|berths|\*/);
    expect(warnings()).toEqual([]);
  });

  it('reads a NULL as the default of its column', async () => {
    insert('a', { berths: null, tags: null });
    expect(await repo.pick(['berths', 'tags', 'chart'])).toEqual([{ berths: 3, tags: [] }]);
  });

  it('leaves out a row that cannot be decoded and one that does not validate, with one warning, and hands both over', async () => {
    insert('a', { tags: '[' });
    insert('b', { berths: -1 });
    insert('c');
    const skipped: SkippedRow[] = [];

    const rows = await repo.pick(['name', 'berths', 'tags'], {}, { orderBy: { id: 'asc' }, onSkipped: (row) => { skipped.push(row); } });

    expect(rows).toEqual([{ name: 'Wharf c', berths: 1, tags: [] }]);
    expect(skipped).toEqual([
      { id: 'a', reason: 'invalid', issues: [expect.stringMatching(/^tags: /)] },
      { id: 'b', reason: 'invalid', issues: [expect.stringMatching(/^berths: /)] },
    ]);
    expect(warnings()).toEqual([[expect.any(String), expect.objectContaining({ collection: 'wharves', read: 3, skipped: 2, ids: ['a', 'b'] })]]);
  });

  it('filters, orders and limits in SQL', async () => {
    for (const id of ['a', 'b', 'c', 'd']) insert(id, { berths: id === 'a' ? 9 : 1 });
    expect(await repo.pick(['id'], { berths: 1 }, { orderBy: { id: 'desc' }, limit: 2, offset: 1 })).toEqual([{ id: 'c' }, { id: 'b' }]);
  });

  it.each([
    ['a name that is no column', 'nmae'],
    ['a column of the table that its rows do not have', 'context'],
    ['a name that every object has', 'toString'],
  ])('refuses %s', async (_what, column) => {
    await expect(repo.pick([column as 'name'])).rejects.toBeInstanceOf(QueryTranslationError);
  });

  it('throws when the read fails, and does not answer none', async () => {
    mockDb.exec('ALTER TABLE wharves RENAME TO elsewhere');
    jest.spyOn(mockDb, 'exec').mockImplementation((() => mockDb) as never);
    await expect(repo.pick(['id'])).rejects.toMatchObject({ code: 'READ_FAILED', collection: 'wharves' });
  });

  it('answers a type that has the columns and no others', async () => {
    insert('a');
    const [row] = await repo.pick(['id', 'name']);
    const name: string = row.name;
    // @ts-expect-error -- `berths` was not selected
    const berths: unknown = row.berths;
    // @ts-expect-error -- nor can a column be named that the row does not have
    const refused = repo.pick(['nmae']);
    await expect(refused).rejects.toThrow();
    expect([name, berths]).toEqual(['Wharf a', undefined]);
  });
});

describe('readInBatches', () => {
  async function walk(where: Where<Wharf> = {}, batchSize = 2, between: () => void = () => undefined, onSkipped?: (row: SkippedRow) => void) {
    const pages: string[][] = [];
    for await (const page of repo.pages(['name'], where, { batchSize, onSkipped })) {
      pages.push(page.map((row) => row.name.replace('Wharf ', '')));
      between();
    }
    return pages;
  }

  it('pages in id order, though the id was not asked for', async () => {
    for (const id of ['c', 'a', 'e', 'b', 'd']) insert(id);
    expect(await walk()).toEqual([['a', 'b'], ['c', 'd'], ['e']]);
    expect(statements).toHaveLength(3);
    expect(statements.every((sql) => !/logbook|vector|\*/.test(sql))).toBe(true);
  });

  it('keeps the filter on every page, a condition in SQL included', async () => {
    for (const id of ['a', 'b', 'c', 'd', 'e']) insert(id, { berths: id === 'b' ? 0 : 1 });
    const { whereSql } = jest.requireActual('@/lib/database/table');
    expect(await walk({ berths: 1, $sql: whereSql('name <> ? OR 0', ['Wharf d']) })).toEqual([['a', 'c'], ['e']]);
  });

  it('goes on past damaged rows, a whole page of them and a last one among them, and names each', async () => {
    for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) insert(id);
    mockDb.prepare(`UPDATE wharves SET name = x'00' WHERE id IN ('c', 'd', 'f')`).run();
    const skipped: (string | null)[] = [];
    expect(await walk({}, 2, undefined, (row) => { skipped.push(row.id); })).toEqual([['a', 'b'], ['e']]);
    expect(skipped).toEqual(['c', 'd', 'f']);
  });

  it('is moved by no row that is added or removed meanwhile', async () => {
    for (const id of ['b', 'c', 'd', 'e']) insert(id);
    let turn = 0;
    const pages = await walk({}, 2, () => {
      if (turn++ > 0) return;
      insert('a');
      mockDb.prepare(`DELETE FROM wharves WHERE id = 'b'`).run();
    });
    expect(pages).toEqual([['b', 'c'], ['d', 'e']]);
  });

  it('yields nothing for no rows', async () => {
    expect(await walk()).toEqual([]);
  });

  it('refuses a batch of nothing, which would never end', async () => {
    insert('a');
    await expect(walk({}, 0)).rejects.toThrow('batchSize must be positive');
  });

  it('throws at a full page with no id to go on from, and does not go round it for ever', async () => {
    mockDb.prepare('DROP TABLE wharves').run();
    mockDb.exec('CREATE TABLE wharves (id, name TEXT)');
    for (let i = 0; i < 3; i++) mockDb.prepare(`INSERT INTO wharves VALUES (NULL, 'adrift')`).run();
    await expect(walk()).rejects.toMatchObject({ code: 'READ_FAILED' });
  });

  it('throws when a later page cannot be read, and does not look finished', async () => {
    for (const id of ['a', 'b', 'c']) insert(id);
    const pages: string[][] = [];
    await expect((async () => {
      for await (const page of repo.pages(['name'], {}, { batchSize: 2 })) {
        pages.push(page.map((row) => row.name));
        mockDb.exec('ALTER TABLE wharves RENAME TO elsewhere');
      }
    })()).rejects.toMatchObject({ code: 'READ_FAILED' });
    expect(pages).toHaveLength(1);
  });
});

describe('findRoomTextMarks', () => {
  const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const SEAT = uuid(9);

  it('answers the targets and the closed-file mark, no text, and a list that cannot be read as a whisper', async () => {
    mockDb.exec('CREATE TABLE chat_messages (id TEXT PRIMARY KEY, chatId TEXT, content BLOB, targetParticipantIds TEXT, drewOnClosedFile INTEGER)');
    const add = (n: number, targets: string | null, chat = uuid(100), drew: number | null = null) =>
      mockDb.prepare('INSERT INTO chat_messages VALUES (?, ?, ?, ?, ?)').run(uuid(n), chat, Buffer.from([1]), targets, drew);
    add(1, null);
    add(2, '[]');
    add(3, JSON.stringify([SEAT]));
    add(4, '["' + SEAT);
    add(5, '{"to":"everyone"}');
    add(6, JSON.stringify([SEAT]), uuid(101));
    add(7, null, uuid(100), 1);
    add(8, null, uuid(100), 0);
    const ops = new ChatMessagesOps({ getMessagesCollection: async () => ({}) } as unknown as ChatOpsContext);

    const found = await ops.findRoomTextMarks(uuid(100), [1, 2, 3, 4, 5, 6, 7, 8].map(uuid));

    expect(Object.fromEntries(found.map((row) => [Number(row.id.slice(-2)), row.targetParticipantIds]))).toEqual({
      2: [], 3: [SEAT], 4: ['unreadable'], 5: ['unreadable'], 7: null,
    });
    expect(found.filter((row) => row.drewOnClosedFile).map((row) => row.id)).toEqual([uuid(7)]);
    expect(found.filter(isLeftOutOfRoomText).map((row) => Number(row.id.slice(-2))).sort()).toEqual([3, 4, 5, 7]);
    expect(statements.filter((sql) => /content/.test(sql))).toEqual([]);
  });
});
