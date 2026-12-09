/**
 * @jest-environment node
 *
 * #413 — repository reads documented as strict, against a real in-memory
 * SQLite database whose collection `find` / `findOne` can be made to fail:
 *
 *   - the extraction-cursor reads (`findByChatId`, `findCursor`,
 *     `findAllByChat`) reject instead of answering "no cursor";
 *   - an image-profile `findByName` / `findDefault` rejects (the repository is
 *     configured to throw), while the embedding-profile binding still answers
 *     null;
 *   - text-replacement `bulkReplace` deletes and inserts in one transaction: a
 *     read or write that fails part-way rejects and leaves the old list as it
 *     was, with nothing of the new list inserted; the conflict check behind
 *     `create` rejects rather than letting a duplicate in.
 *
 * The tests this replaces stubbed the base helper to reject, which the real
 * helper never did: it had already turned the failure into null / [].
 */

import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import path from 'path';
import type { Database as DatabaseType } from 'better-sqlite3';
import type { z } from 'zod';

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() };
  mock.child.mockReturnValue(mock);
  return { logger: mock };
});

let mockDb: DatabaseType;
/** What `getRawDatabase` hands out; defaults to `mockDb`. */
let mockRawDb: DatabaseType | null = null;
const mockSchemas = new Map<string, z.ZodType>();
/** When set, every collection's `find` / `findOne` throws. */
let mockFailFinds = false;

jest.mock('@/lib/database/manager', () => {
  const { generateDDL, classifySchemaColumns } = jest.requireActual('@/lib/database/schema-translator');
  const { SQLiteCollection } = jest.requireActual('@/lib/database/backends/sqlite/backend');
  return {
    ensureCollection: jest.fn(async (name: string, schema: z.ZodType) => {
      mockSchemas.set(name, schema);
      for (const sql of generateDDL(name, schema)) mockDb.exec(sql);
    }),
    registerBlobColumns: jest.fn(),
    rawQuery: jest.fn(async (sql: string, params: unknown[] = []) => mockDb.prepare(sql).all(...params)),
    getDatabaseAsync: jest.fn(async () => ({
      getCollection: (name: string) => {
        const { jsonColumns, arrayColumns, booleanColumns } = classifySchemaColumns(name, mockSchemas.get(name));
        const collection = new SQLiteCollection(mockDb, name, jsonColumns, arrayColumns, booleanColumns, [], []);
        const find = collection.find.bind(collection);
        const findOne = collection.findOne.bind(collection);
        collection.find = async (...args: unknown[]) => {
          if (mockFailFinds) throw new Error('database is locked');
          return find(...args);
        };
        collection.findOne = async (...args: unknown[]) => {
          if (mockFailFinds) throw new Error('database is locked');
          return findOne(...args);
        };
        return collection;
      },
    })),
  };
});

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/client'),
  getRawDatabase: () => mockRawDb ?? mockDb,
}));

import { MemoryExtractionCursorsRepository } from '@/lib/database/repositories/memory-extraction-cursors.repository';
import { ImageProfilesRepository } from '@/lib/database/repositories/image-profiles.repository';
import { EmbeddingProfilesRepository } from '@/lib/database/repositories/embedding-profiles.repository';
import {
  TextReplacementRulesRepository,
  TextReplacementRuleConflictError,
} from '@/lib/database/repositories/text-replacement-rules.repository';

// The jest moduleNameMapper mocks bare `better-sqlite3`; require the real
// binding by absolute path so this suite runs actual SQL.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

// Creates stamp the single user's id (refactor 4.17 data-model leftovers, Phase 8), so the suite's rows belong to that user.
const USER = SINGLE_USER_ID;
const CHAT_A = '22222222-2222-4222-8222-222222222222';
const CHAT_B = '33333333-3333-4333-8333-333333333333';

beforeEach(() => {
  mockDb = new Database(':memory:');
  mockRawDb = null;
  mockSchemas.clear();
  mockFailFinds = false;
});

afterEach(() => mockDb.close());

describe('extraction cursor reads (#413)', () => {
  async function seeded(): Promise<MemoryExtractionCursorsRepository> {
    const repo = new MemoryExtractionCursorsRepository();
    await repo.setCursor(CHAT_A, 'other-fold', 'msg-a1');
    await repo.setCursor(CHAT_A, 'turn', 'msg-a2');
    await repo.setCursor(CHAT_B, 'episode-fold', 'msg-b1');
    return repo;
  }

  it('reads the cursors when the table can be read', async () => {
    const repo = await seeded();

    expect(await repo.findByChatId(CHAT_A)).toEqual({ 'other-fold': 'msg-a1', turn: 'msg-a2' });
    expect(await repo.findCursor(CHAT_B, 'episode-fold')).toBe('msg-b1');
    expect(await repo.findCursor(CHAT_B, 'turn')).toBeNull();
    const byChat = await repo.findAllByChat();
    expect(byChat.get(CHAT_A)).toEqual({ 'other-fold': 'msg-a1', turn: 'msg-a2' });
    expect(byChat.get(CHAT_B)).toEqual({ 'episode-fold': 'msg-b1' });
  });

  it('rejects a failed read instead of answering "no cursor"', async () => {
    const repo = await seeded();
    mockFailFinds = true;

    await expect(repo.findByChatId(CHAT_A)).rejects.toThrow(/database is locked/);
    await expect(repo.findCursor(CHAT_A, 'other-fold')).rejects.toThrow(/database is locked/);
    await expect(repo.findAllByChat()).rejects.toThrow(/database is locked/);
  });
});

describe('defaultable profile finders (#413)', () => {
  it('an image profile is found by name and as the default', async () => {
    const repo = new ImageProfilesRepository();
    const created = await repo.create({
      userId: USER,
      name: 'Studio',
      provider: 'OPENAI',
      modelName: 'gpt-image-1',
      parameters: {},
      isDefault: true,
      isDangerousCompatible: false,
      tags: [],
    });

    expect((await repo.findByName(USER, 'Studio'))?.id).toBe(created.id);
    expect((await repo.findDefault(USER))?.id).toBe(created.id);
    expect(await repo.findByName(USER, 'Nobody')).toBeNull();
  });

  it('an image-profile lookup rejects a failed read (onFinderFailure: throw)', async () => {
    const repo = new ImageProfilesRepository();
    // Mint the table, then make reads fail.
    expect(await repo.findByName(USER, 'Studio')).toBeNull();
    mockFailFinds = true;

    await expect(repo.findByName(USER, 'Studio')).rejects.toThrow(/database is locked/);
    await expect(repo.findDefault(USER)).rejects.toThrow(/database is locked/);
  });

  it('an embedding-profile lookup still answers null for a failed read (onFinderFailure: null)', async () => {
    const repo = new EmbeddingProfilesRepository();
    expect(await repo.findByName(USER, 'Local')).toBeNull();
    mockFailFinds = true;

    expect(await repo.findByName(USER, 'Local')).toBeNull();
    expect(await repo.findDefault(USER)).toBeNull();
  });
});

describe('text replacement rules (#413)', () => {
  const rule = (fromText: string, toText: string, sortOrder = 0) => ({
    fromText,
    toText,
    caseSensitive: false,
    enabled: true,
    sortOrder,
  });
  const stored = () =>
    (mockDb.prepare('SELECT fromText FROM "text_replacement_rules" ORDER BY fromText').all() as Array<{ fromText: string }>)
      .map((row) => row.fromText);

  it('replaces the whole list, in the order given', async () => {
    const repo = new TextReplacementRulesRepository();
    await repo.create(rule('teh', 'the'));
    await repo.create(rule('adn', 'and'));

    const created = await repo.bulkReplace([rule('wnat', 'want'), rule('recieve', 'receive'), rule('alot', 'a lot')]);

    expect(created.map((r) => r.fromText)).toEqual(['wnat', 'recieve', 'alot']);
    expect(stored()).toEqual(['alot', 'recieve', 'wnat']);
    expect((await repo.list()).map((r) => r.fromText)).toEqual(['wnat', 'recieve', 'alot']);
    const row = mockDb.prepare('SELECT caseSensitive, enabled FROM "text_replacement_rules" WHERE fromText = ?').get('alot');
    expect(row).toEqual({ caseSensitive: 0, enabled: 1 });
  });

  it('a read that fails inside the replacement rejects and inserts nothing', async () => {
    const repo = new TextReplacementRulesRepository();
    await repo.create(rule('teh', 'the'));
    // The transaction's own read of the table fails.
    mockRawDb = new Proxy(mockDb, {
      get(target, prop, receiver) {
        if (prop === 'prepare') {
          return (sql: string) => {
            if (/SELECT COUNT/i.test(sql)) throw new Error('database is locked');
            return target.prepare(sql);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

    await expect(repo.bulkReplace([rule('wnat', 'want'), rule('adn', 'and')])).rejects.toThrow(/database is locked/);

    mockRawDb = null;
    expect(stored()).toEqual(['teh']);
  });

  it('a write that fails part-way rolls the whole replacement back', async () => {
    const repo = new TextReplacementRulesRepository();
    await repo.create(rule('teh', 'the'));
    await repo.create(rule('adn', 'and'));
    mockDb.exec(`
      CREATE TRIGGER refuse_poison BEFORE INSERT ON "text_replacement_rules"
      WHEN NEW.fromText = 'poison' BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END;
    `);

    await expect(
      repo.bulkReplace([rule('wnat', 'want'), rule('poison', 'x'), rule('alot', 'a lot')]),
    ).rejects.toThrow(/disk I\/O error/);

    expect(stored()).toEqual(['adn', 'teh']);
  });

  it('refuses a list that repeats a rule before writing anything', async () => {
    const repo = new TextReplacementRulesRepository();
    await repo.create(rule('teh', 'the'));

    await expect(repo.bulkReplace([rule('Wnat', 'want'), rule('wnat', 'want')])).rejects.toBeInstanceOf(
      TextReplacementRuleConflictError,
    );
    expect(stored()).toEqual(['teh']);
  });

  it('the conflict check behind create rejects a failed read instead of letting a duplicate in', async () => {
    const repo = new TextReplacementRulesRepository();
    await repo.create(rule('teh', 'the'));
    mockFailFinds = true;

    await expect(repo.create(rule('teh', 'the'))).rejects.toThrow(/database is locked/);

    mockFailFinds = false;
    expect(stored()).toEqual(['teh']);
  });
});
