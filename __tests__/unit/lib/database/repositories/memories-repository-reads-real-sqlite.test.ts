/**
 * MemoriesRepository reads and stamps against a real in-memory SQLite
 * database (tables built from the Zod schema, real `SQLiteCollection`s, raw
 * SQL run as written):
 *
 *   - `findRecentWithKeyword` matches the exact keyword element (it used to
 *     LIKE-match a quoted keyword against `json_each.value`, which is unquoted,
 *     and so never matched), and leaves superseded rows out in SQL so they do
 *     not use up the limit.
 *   - Stamping `lastAccessedAt` (recall) and `consolidatedAt` (the
 *     consolidator) leaves `updatedAt` alone: neither edits the memory.
 *   - The about-characters partition breaks ties on `id`, like the other
 *     best-first orderings.
 *   - The Commonplace list pages in SQL when there is no search term, and the
 *     search path keeps its matching.
 */

import path from 'path';
import type { Database as DatabaseType } from 'better-sqlite3';
import type { z } from 'zod';

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() };
  mock.child.mockReturnValue(mock);
  return { logger: mock };
});

let mockDb: DatabaseType;
const mockSchemas = new Map<string, z.ZodType>();

jest.mock('@/lib/database/manager', () => {
  const { generateDDL, classifySchemaColumns } = jest.requireActual('@/lib/database/schema-translator');
  const { SQLiteCollection } = jest.requireActual('@/lib/database/backends/sqlite/backend');
  return {
    ensureCollection: jest.fn(async (name: string, schema: z.ZodType) => {
      mockSchemas.set(name, schema);
      for (const sql of generateDDL(name, schema)) mockDb.exec(sql);
    }),
    rawQuery: jest.fn(async (sql: string, params: unknown[] = []) => mockDb.prepare(sql).all(...params)),
    getDatabaseAsync: jest.fn(async () => ({
      getCollection: (name: string) => {
        const { jsonColumns, arrayColumns, booleanColumns } = classifySchemaColumns(name, mockSchemas.get(name));
        return new SQLiteCollection(mockDb, name, jsonColumns, arrayColumns, booleanColumns, ['embedding'], []);
      },
    })),
  };
});

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/client'),
  getRawDatabase: () => mockDb,
}));

import { MemoriesRepository } from '@/lib/database/repositories/memories.repository';
import type { Memory } from '@/lib/schemas/types';

// The jest moduleNameMapper mocks bare `better-sqlite3`; require the real
// binding by absolute path so this suite runs actual SQL.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const CHARACTER = '55555555-5555-4555-8555-555555555555';
const OTHER = '66666666-6666-4666-8666-666666666666';
const THIRD = '77777777-7777-4777-8777-777777777777';
const KEYWORD = 'stated particulars';
const OLD = '2026-01-01T00:00:00.000Z';

let seq = 0;
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

beforeEach(() => {
  mockDb = new Database(':memory:');
  mockSchemas.clear();
  seq = 0;
});

afterEach(() => mockDb.close());

async function seed(
  repo: MemoriesRepository,
  overrides: Partial<Memory> & { id?: string } = {},
): Promise<Memory> {
  seq++;
  const { id, createdAt, updatedAt, ...data } = overrides;
  const at = createdAt ?? new Date(Date.UTC(2026, 0, 1, 0, seq)).toISOString();
  return repo.create(
    {
      characterId: CHARACTER,
      content: `memory ${seq}`,
      summary: `summary ${seq}`,
      keywords: [],
      tags: [],
      importance: 0.5,
      source: 'AUTO',
      ...data,
    } as unknown as Parameters<MemoriesRepository['create']>[0],
    { id: id ?? uuid(seq), createdAt: at, updatedAt: updatedAt ?? at },
  );
}

const column = (id: string, name: string) =>
  (mockDb.prepare(`SELECT "${name}" AS v FROM memories WHERE id = ?`).get(id) as { v: unknown }).v;

describe('findRecentWithKeyword', () => {
  it('finds the live rows that carry the exact keyword, newest first', async () => {
    const repo = new MemoriesRepository();
    const older = await seed(repo, { keywords: ['harbour', KEYWORD] });
    const newer = await seed(repo, { keywords: [KEYWORD] });
    await seed(repo, { keywords: ['harbour'] });
    await seed(repo, { keywords: [`${KEYWORD} (retold)`] });
    await seed(repo, { characterId: OTHER, keywords: [KEYWORD] });

    const found = await repo.findRecentWithKeyword(CHARACTER, KEYWORD);

    expect(found.map((m) => m.id)).toEqual([newer.id, older.id]);
  });

  it('leaves superseded rows out before the limit, so they cannot crowd out a live one', async () => {
    const repo = new MemoriesRepository();
    const live = await seed(repo, { keywords: [KEYWORD] });
    const digest = await seed(repo, { source: 'CONSOLIDATED' });
    for (let i = 0; i < 3; i++) {
      await seed(repo, { keywords: [KEYWORD], supersededById: digest.id });
    }

    const found = await repo.findRecentWithKeyword(CHARACTER, KEYWORD, 2);

    expect(found.map((m) => m.id)).toEqual([live.id]);
  });
});

describe('stamps that are not edits leave updatedAt alone', () => {
  it('updateAccessTimeBulk writes lastAccessedAt only', async () => {
    const repo = new MemoriesRepository();
    const a = await seed(repo, { createdAt: OLD, updatedAt: OLD });
    const b = await seed(repo, { createdAt: OLD, updatedAt: OLD });

    expect(await repo.updateAccessTimeBulk(CHARACTER, [a.id, b.id])).toBe(2);

    for (const id of [a.id, b.id]) {
      expect(column(id, 'lastAccessedAt')).not.toBeNull();
      expect(column(id, 'updatedAt')).toBe(OLD);
    }
  });

  it('updateAccessTimeBulk is scoped to the character', async () => {
    const repo = new MemoriesRepository();
    const theirs = await seed(repo, { characterId: OTHER });

    expect(await repo.updateAccessTimeBulk(CHARACTER, [theirs.id])).toBe(0);
    expect(column(theirs.id, 'lastAccessedAt')).toBeNull();
  });

  it('markConsidered writes consolidatedAt only', async () => {
    const repo = new MemoriesRepository();
    const a = await seed(repo, { createdAt: OLD, updatedAt: OLD });
    const when = '2026-06-01T00:00:00.000Z';

    expect(await repo.markConsidered(CHARACTER, [a.id], when)).toBe(1);

    expect(column(a.id, 'consolidatedAt')).toBe(when);
    expect(column(a.id, 'updatedAt')).toBe(OLD);
  });
});

describe('findByCharacterAboutCharacters', () => {
  it('breaks a tie on score and recency by id', async () => {
    const repo = new MemoriesRepository();
    const same = { aboutCharacterId: OTHER, createdAt: OLD, updatedAt: OLD };
    // Inserted in the reverse of id order, so insertion order cannot pass for the tie-break.
    await seed(repo, { ...same, id: uuid(902) });
    await seed(repo, { ...same, id: uuid(901) });
    await seed(repo, { aboutCharacterId: THIRD, createdAt: OLD, updatedAt: OLD, id: uuid(903) });

    const found = await repo.findByCharacterAboutCharacters(CHARACTER, [OTHER, THIRD], 1);

    expect(found.map((m) => m.id).sort()).toEqual([uuid(901), uuid(903)]);
  });
});

describe('findByCharacterIdPaginated', () => {
  it('pages in SQL with the total of every matching row', async () => {
    const repo = new MemoriesRepository();
    const rows: Memory[] = [];
    for (let i = 0; i < 7; i++) rows.push(await seed(repo));
    await seed(repo, { characterId: OTHER });
    await seed(repo, { source: 'MANUAL' });
    const newestFirst = rows.map((m) => m.id).reverse();

    const first = await repo.findByCharacterIdPaginated(CHARACTER, { limit: 3, offset: 0, source: 'AUTO' });
    const third = await repo.findByCharacterIdPaginated(CHARACTER, { limit: 3, offset: 6, source: 'AUTO' });
    const oldestFirst = await repo.findByCharacterIdPaginated(CHARACTER, {
      limit: 2, offset: 1, source: 'AUTO', sortBy: 'createdAt', sortOrder: 'asc',
    });

    expect(first.totalCount).toBe(7);
    expect(first.memories.map((m) => m.id)).toEqual(newestFirst.slice(0, 3));
    expect(third.memories.map((m) => m.id)).toEqual(newestFirst.slice(6));
    expect(oldestFirst.memories.map((m) => m.id)).toEqual(rows.slice(1, 3).map((m) => m.id));
  });

  it('keeps the search path: content, summary or keyword, case-folded', async () => {
    const repo = new MemoriesRepository();
    const inContent = await seed(repo, { content: 'The ÉCLAIR was stale' });
    const inKeyword = await seed(repo, { keywords: ['éclair'] });
    await seed(repo, { content: 'Nothing to see' });

    const result = await repo.findByCharacterIdPaginated(CHARACTER, { limit: 10, offset: 0, search: 'éclair' });

    expect(result.totalCount).toBe(2);
    expect(result.memories.map((m) => m.id)).toEqual([inKeyword.id, inContent.id]);
  });
});

describe('a failed read is not an empty answer', () => {
  it('findIndexRowsByCharacterId throws, so the index cache does not keep an empty store (#908)', async () => {
    const repo = new MemoriesRepository();
    await seed(repo);
    expect(await repo.findIndexRowsByCharacterId(CHARACTER)).toEqual([]);

    mockDb.exec('DROP TABLE memories');

    await expect(repo.findIndexRowsByCharacterId(CHARACTER)).rejects.toThrow('no such table');
  });

  it('findHotDigests answers [] by default and throws under strict (#969)', async () => {
    const repo = new MemoriesRepository();
    const digest = await seed(repo, { source: 'CONSOLIDATED', aboutCharacterId: OTHER });
    expect((await repo.findHotDigests(CHARACTER, OTHER, 5, { strict: true })).map((m) => m.id)).toEqual([digest.id]);
    // A bucket that really is empty is empty either way.
    expect(await repo.findHotDigests(CHARACTER, THIRD, 5, { strict: true })).toEqual([]);

    mockDb.exec('DROP TABLE memories');

    expect(await repo.findHotDigests(CHARACTER, OTHER, 5)).toEqual([]);
    await expect(repo.findHotDigests(CHARACTER, OTHER, 5, { strict: true })).rejects.toThrow('no such table');
  });

  it('findHotDigests under strict throws for a bucket none of whose rows can be read (#969)', async () => {
    const repo = new MemoriesRepository();
    const digest = await seed(repo, { source: 'CONSOLIDATED', aboutCharacterId: OTHER });
    mockDb.prepare(`UPDATE memories SET importance = 'nonsense' WHERE id = ?`).run(digest.id);

    expect(await repo.findHotDigests(CHARACTER, OTHER, 5)).toEqual([]);
    await expect(repo.findHotDigests(CHARACTER, OTHER, 5, { strict: true })).rejects.toThrow('could be read');
  });

  it('countKeystones throws, so a limit is not passed on a count nobody could make', async () => {
    const repo = new MemoriesRepository();
    await seed(repo, { keystone: true });
    expect(await repo.countKeystones(CHARACTER, null)).toBe(1);
    expect(await repo.countKeystones(THIRD, null)).toBe(0);

    mockDb.exec('DROP TABLE memories');

    await expect(repo.countKeystones(CHARACTER, null)).rejects.toThrow('no such table');
  });
});

describe('findDigestsContainingMembers', () => {
  const manager = jest.requireMock<{
    rawQuery: jest.Mock<Promise<unknown[]>, [string, unknown[]?]>;
  }>('@/lib/database/manager');
  const isCountedStatement = (sql: string) =>
    /^\s*SELECT\b/.test(sql) && sql.includes('consolidatedFrom');

  it('finds digests for 1,000 members in one statement', async () => {
    const repo = new MemoriesRepository();
    const members = Array.from({ length: 1000 }, (_, i) => uuid(1000 + i));
    const first = await seed(repo, { source: 'CONSOLIDATED', consolidatedFrom: [members[0]] });
    const last = await seed(repo, { source: 'CONSOLIDATED', consolidatedFrom: [members[999]] });
    await seed(repo, { source: 'CONSOLIDATED', consolidatedFrom: [uuid(5000)] });
    manager.rawQuery.mockClear();

    const found = await repo.findDigestsContainingMembers([CHARACTER], members);

    expect(found.map((row) => row.id).sort()).toEqual([first.id, last.id].sort());
    for (const row of found) {
      expect(Array.isArray(row.consolidatedFrom)).toBe(true);
    }
    const counted = manager.rawQuery.mock.calls.filter(([sql]) => isCountedStatement(sql));
    expect(counted).toHaveLength(1);
  });

  it('runs one statement per holder, with no event-loop turn between them', async () => {
    const repo = new MemoriesRepository();
    const member = uuid(1000);
    const mine = await seed(repo, { characterId: CHARACTER, source: 'CONSOLIDATED', consolidatedFrom: [member] });
    const theirs = await seed(repo, { characterId: OTHER, source: 'CONSOLIDATED', consolidatedFrom: [member] });
    // retireMemories deletes by this read: a turn between holders would let another writer in.
    const order: string[] = [];
    const original = manager.rawQuery.getMockImplementation();
    manager.rawQuery.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (isCountedStatement(sql)) order.push('read');
      return original ? original(sql, params) : [];
    });

    try {
      const turn = new Promise<void>((resolve) => setImmediate(() => {
        order.push('turn');
        resolve();
      }));
      const found = await repo.findDigestsContainingMembers([CHARACTER, OTHER], [member]);

      expect(found.map((row) => row.id).sort()).toEqual([mine.id, theirs.id].sort());
      await turn;
      expect(order).toEqual(['read', 'read', 'turn']);
    } finally {
      if (original) manager.rawQuery.mockImplementation(original);
    }
  });

  it('returns only valid-JSON digests of the given holders naming a member', async () => {
    const repo = new MemoriesRepository();
    const a = uuid(1000);
    const b = uuid(1001);
    const x = uuid(1002);

    const withAX = await seed(repo, { source: 'CONSOLIDATED', consolidatedFrom: [a, x] });
    const withAB = await seed(repo, { source: 'CONSOLIDATED', consolidatedFrom: [a, b] });
    const withBB = await seed(repo, { source: 'CONSOLIDATED', consolidatedFrom: [b, b] });
    await seed(repo, { source: 'CONSOLIDATED', consolidatedFrom: [] });
    await seed(repo, { source: 'CONSOLIDATED', consolidatedFrom: [x] });
    const emptyText = await seed(repo, { source: 'CONSOLIDATED', consolidatedFrom: [] });
    mockDb.prepare('UPDATE memories SET consolidatedFrom = ? WHERE id = ?').run('', emptyText.id);
    const truncated = await seed(repo, { source: 'CONSOLIDATED', consolidatedFrom: [] });
    mockDb.prepare('UPDATE memories SET consolidatedFrom = ? WHERE id = ?').run(`["${a}","`, truncated.id);
    const jsonObject = await seed(repo, { source: 'CONSOLIDATED', consolidatedFrom: [] });
    mockDb.prepare('UPDATE memories SET consolidatedFrom = ? WHERE id = ?').run(`{"0":"${a}"}`, jsonObject.id);
    await seed(repo, { characterId: OTHER, source: 'CONSOLIDATED', consolidatedFrom: [a] });

    const found = await repo.findDigestsContainingMembers([CHARACTER, CHARACTER], [a, b, a]);

    const byId = new Map(found.map((row) => [row.id, row]));
    expect(found).toHaveLength(4);
    expect([...byId.keys()].sort()).toEqual([withAX.id, withAB.id, withBB.id, jsonObject.id].sort());
    expect(byId.get(withAX.id)).toEqual({ id: withAX.id, characterId: CHARACTER, consolidatedFrom: [a, x] });
    expect(byId.get(withAB.id)).toEqual({ id: withAB.id, characterId: CHARACTER, consolidatedFrom: [a, b] });
    expect(byId.get(withBB.id)).toEqual({ id: withBB.id, characterId: CHARACTER, consolidatedFrom: [b, b] });
    expect(byId.get(jsonObject.id)).toEqual({ id: jsonObject.id, characterId: CHARACTER, consolidatedFrom: null });
  });
});
