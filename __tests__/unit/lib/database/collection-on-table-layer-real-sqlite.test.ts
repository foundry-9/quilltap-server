/**
 * The collection builds its SQL and its rows with the table layer
 * (`table-sql.ts`, `table-codec.ts`), and keeps its lenient reading
 * (refactor 5.1, S3.P11). On real SQLite, with the tables of the snapshot.
 */

import path from 'path';
import type { Database as DatabaseType } from 'better-sqlite3';

import { collectionOf } from '@/lib/database/backends/sqlite/backend';
import { isQueryTranslationError } from '@/lib/database/query-translation-error';
import { wardrobeWearStats } from '@/lib/database/tables/characters';
import { conversationChunks } from '@/lib/database/tables/chats';
import { llmLogs } from '@/lib/database/tables/llm-logs';
import { memories } from '@/lib/database/tables/memory';
import { TEXT_BLOB_MAGIC, TEXT_BLOB_VERSION, TEXT_CODEC_BROTLI } from '@/lib/database/text-compression';
import { UnitOfWorkRefusedError, unitOfWorkOn } from '@/lib/database/unit-of-work';
import { EMBEDDING_BLOB_MAGIC, EMBEDDING_BLOB_VERSION, EMBEDDING_DTYPE_INT8, float32ToBlobRaw } from '@/lib/embedding/float32-conversion';
import { logger } from '@/lib/logger';
import { runDry } from '@/lib/repositories/dry-scope';
import snapshotJson from '@/migrations/bootstrap/current-schema.generated.json';
import { applySchema, type SchemaSnapshot } from '@/migrations/bootstrap/schema-snapshot';
import { defineFence } from '../../../helpers/fence';

// The bare name is mocked in the unit suite; this is the real driver.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3')) as new (file: string) => DatabaseType;

type Row = Record<string, unknown>;
const AT = '2026-05-04T10:00:00.000Z';

let db: DatabaseType;
const open = (table: Parameters<typeof collectionOf>[1]) => collectionOf<Row>(db, table);
const stored = (id: string) => db.prepare('SELECT * FROM memories WHERE id = ?').get(id) as Row;
const memory = (id: string, extra: Row = {}): Row => ({
  id, characterId: 'c1', content: 'The lamps are lit.', summary: 'Lamps', keywords: ['lamps'], tags: [], createdAt: AT, updatedAt: AT, ...extra,
});
const log = (id: string, extra: Row = {}): Row => ({
  id, userId: 'u1', type: 'CHAT_MESSAGE', provider: 'OPENAI', modelName: 'brass-1', request: { model: 'brass-1' }, response: { content: 'Lit.' }, createdAt: AT, updatedAt: AT, ...extra,
});
const ids = (rows: Row[]) => rows.map((row) => row.id);

beforeEach(() => {
  db = new Database(':memory:');
  applySchema(db, (snapshotJson as SchemaSnapshot).databases.main);
});
afterEach(() => { db.close(); });

describe('reading', () => {
  it('a NULL is null where the schema takes null and refuses undefined, and undefined elsewhere', async () => {
    db.prepare(`INSERT INTO wardrobe_wear_stats (id, itemId, wearerCharacterId, wearCount, firstWornAt, lastWornAt, lastWornChatId, createdAt, updatedAt)
      VALUES ('w1', 'i1', NULL, 2, ?, ?, NULL, ?, ?)`).run(AT, AT, AT, AT);
    expect(await open(wardrobeWearStats).findOne({ id: 'w1' })).toMatchObject({ wearerCharacterId: null, lastWornChatId: null });

    await open(memories).insertOne(memory('m1'));
    expect((await open(memories).findOne({ id: 'm1' }))!.chatId).toBeUndefined();
  });

  it('an offset needs no limit, and a limit of 0 is none', async () => {
    await open(memories).insertMany(['m1', 'm2', 'm3'].map((id) => memory(id)));
    expect(ids(await open(memories).find({}, { sort: { id: 'asc' }, skip: 1 }))).toEqual(['m2', 'm3']);
    expect(ids(await open(memories).find({}, { sort: { id: -1 }, limit: 0 }))).toEqual(['m3', 'm2', 'm1']);
  });

  it.each<[string, Row]>([
    ['$in', { $in: ['lamps'] }],
    ['$contains', { $contains: 'amp' }],
    ['$startsWith', { $startsWith: 'lam' }],
    ['$regex', { $regex: 'l.mps' }],
  ])('a filter inside a list passes over a row whose list is an empty text: %s', async (_operator, test) => {
    await open(memories).insertMany([memory('m1'), memory('m2')]);
    db.prepare(`UPDATE memories SET keywords = '' WHERE id = 'm2'`).run();
    expect(ids(await open(memories).find({ keywords: test }))).toEqual(['m1']);
  });

  it('a path into an object passes over a row whose object is an empty text', async () => {
    applySchema(db, (snapshotJson as SchemaSnapshot).databases.llmLogs);
    await open(llmLogs).insertMany([log('l1', { usage: { totalTokens: 9 } }), log('l2')]);
    db.prepare(`UPDATE llm_logs SET usage = '' WHERE id = 'l2'`).run();
    expect(ids(await open(llmLogs).find({ 'usage.totalTokens': { $gt: 5 } }))).toEqual(['l1']);
    expect(ids(await open(llmLogs).find({ 'usage.totalTokens': null }))).toEqual(['l2']);
  });

  it.each<[string, Row]>([
    ['$startsWith', { request: { $startsWith: 'brass' } }],
    ['$regex', { request: { $regex: 'brass' } }],
    ['$contains', { request: { $contains: 'brass' } }],
    ['$in', { request: { $in: ['brass'] } }],
    ['$like', { request: { $like: 'brass' } }],
    ['a value', { request: 'brass' }],
    ['a path', { 'request.model': 'brass' }],
    ['a path, for null', { 'request.model': null }],
  ])('a column that is JSON and compressed is only tested for null: %s is refused', async (_shape, filter) => {
    applySchema(db, (snapshotJson as SchemaSnapshot).databases.llmLogs);
    await open(llmLogs).insertOne(log('l1'));
    const error = await open(llmLogs).find(filter).then(() => 'answered', (thrown: unknown) => thrown);
    expect(isQueryTranslationError(error)).toBe(true);
    expect(ids(await open(llmLogs).find({ request: { $ne: null } }))).toEqual(['l1']);
  });

  it.each([
    ['a list', memories, 'keywords'],
    ['a vector', memories, 'embedding'],
    ['compressed text', conversationChunks, 'content'],
    ['a JSON object', llmLogs, 'usage'],
  ] as const)('a sort on a column that is stored encoded is refused: %s', async (_kind, table, column) => {
    applySchema(db, (snapshotJson as SchemaSnapshot).databases.llmLogs);
    const error = await open(table).find({}, { sort: { [column]: 1 } }).then(() => 'answered', (thrown: unknown) => thrown);
    expect(isQueryTranslationError(error)).toBe(true);
    expect((error as Error).message).toContain('its order means nothing');
  });

  it('a filter inside a list fails on a damaged list: the row is neither a match nor passed over', async () => {
    await open(memories).insertMany([memory('m1'), memory('m2')]);
    db.prepare(`UPDATE memories SET keywords = '["lam' WHERE id = 'm2'`).run();
    await expect(open(memories).find({ keywords: { $in: ['lamps'] } })).rejects.toThrow('malformed JSON');
  });

  it('a damaged column is still read as well as it can be, with one warning for each column of a read', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger as never);
    try {
      await open(memories).insertMany([memory('m1'), memory('m2'), memory('m3', { embedding: new Float32Array([1, 0]) })]);
      db.prepare(`UPDATE memories SET keywords = '["lam' WHERE id IN ('m1', 'm2')`).run();
      const cutOff = Buffer.concat([Buffer.from([EMBEDDING_BLOB_MAGIC, EMBEDDING_BLOB_VERSION, EMBEDDING_DTYPE_INT8, 9, 0, 0, 0, 0]), Buffer.from([1])]);
      db.prepare('UPDATE memories SET embedding = ? WHERE id = ?').run(cutOff, 'm3');

      const [first, second, third] = await open(memories).find({}, { sort: { id: 1 } });
      expect([first.keywords, second.keywords, third.keywords]).toEqual([undefined, undefined, ['lamps']]);
      // Nine bytes: the two floats they hold, and no error.
      expect(third.embedding).toEqual(new Float32Array(new Uint8Array(cutOff).slice(0, 8).buffer));

      const warned = warn.mock.calls.map(([, context]) => context);
      expect(warned).toEqual([
        expect.objectContaining({ table: 'memories', column: 'keywords', rows: 2, firstId: 'm1' }),
        expect.objectContaining({ table: 'memories', column: 'embedding', rows: 1, firstId: 'm3' }),
      ]);
      expect(JSON.stringify(warned)).not.toContain('["lam');
    } finally {
      warn.mockRestore();
    }
  });

  it('compressed text that does not decompress is still answered as text', async () => {
    db.pragma('foreign_keys = OFF');
    const chunks = open(conversationChunks);
    await chunks.insertOne({
      id: 'k1', chatId: 'c1', interchangeIndex: 0, content: 'Good evening.', participantNames: [], messageIds: [], createdAt: AT, updatedAt: AT,
    });
    const damaged = Buffer.concat([Buffer.from([TEXT_BLOB_MAGIC, TEXT_BLOB_VERSION, TEXT_CODEC_BROTLI]), Buffer.from('not brotli')]);
    db.prepare('UPDATE conversation_chunks SET content = ?').run(damaged);
    expect((await chunks.findOne({ id: 'k1' }))!.content).toBe('not brotli');
  });

  it('the older forms of a vector are read, and none of them is damage', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger as never);
    try {
      await open(memories).insertMany(['m1', 'm2', 'm3', 'm4'].map((id) => memory(id)));
      const put = db.prepare('UPDATE memories SET embedding = ? WHERE id = ?');
      put.run(float32ToBlobRaw([0.5, -0.25]), 'm1');
      put.run('[0.5,-0.25]', 'm2');
      put.run('{"0":0.5,"1":-0.25}', 'm3');
      put.run('', 'm4');
      const vectors = (await open(memories).find({}, { sort: { id: 1 } })).map(({ embedding }) => embedding && Array.from(embedding as Float32Array));
      expect(vectors).toEqual([[0.5, -0.25], [0.5, -0.25], [0.5, -0.25], undefined]);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});

describe('writing', () => {
  it('a value its column could not give back is refused, and nothing is written', async () => {
    const collection = open(memories);
    await collection.insertOne(memory('m1'));
    const refused = [
      () => collection.insertOne(memory('m2', { summary: { text: 'Lamps' } })),
      () => collection.insertMany([memory('m2'), memory('m3', { summary: ['Lamps'] })]),
      () => collection.updateOne({ id: 'm1' }, { $set: { summary: ['Lamps'] } }),
      () => collection.updateMany({ id: 'm1' }, { summary: { text: 'Lamps' } }),
      () => collection.findOneAndUpdate({ id: 'm1' }, { $inc: { importance: undefined as never } }),
    ];
    for (const write of refused) {
      const error = await write().then(() => 'written', (thrown: unknown) => thrown);
      expect(isQueryTranslationError(error)).toBe(true);
    }
    expect(db.prepare('SELECT id, summary FROM memories').all()).toEqual([{ id: 'm1', summary: 'Lamps' }]);
  });

  it('a key that is there and undefined clears its column, in an insert as in an update', async () => {
    const collection = open(memories);
    await collection.insertMany([memory('m1', { source: undefined, embedding: [] })]);
    await collection.insertOne(memory('m2', { chatId: 'chat' }));
    expect(stored('m1')).toMatchObject({ source: null, embedding: null });
    // Not named at all: the column's default.
    expect(stored('m2').source).toBe('MANUAL');

    await collection.updateOne({ id: 'm2' }, { $set: { source: undefined, embedding: [] }, $unset: { chatId: true } });
    expect(stored('m2')).toMatchObject({ source: null, embedding: null, chatId: null });
  });

  it('a filter that every row meets still writes to every row', async () => {
    const collection = open(memories);
    await collection.insertMany([memory('m1'), memory('m2')]);
    expect((await collection.updateMany({}, { summary: 'All' })).modifiedCount).toBe(2);
    expect((await collection.deleteMany({ id: { $nin: [] } })).deletedCount).toBe(2);
  });
});

describe('insertMany is a unit of work', () => {
  it('writes all of its rows or none, inside another unit as well', async () => {
    const collection = open(memories);
    await expect(collection.insertMany([memory('m1'), memory('m1')])).rejects.toThrow('UNIQUE');
    expect(ids(await collection.find({}))).toEqual([]);

    let inner: Promise<unknown> | undefined;
    expect(() => unitOfWorkOn(db, 'main', 'a test', () => {
      inner = collection.insertMany([memory('m2')]);
      throw new Error('the outer unit fails');
    })).toThrow('the outer unit fails');
    await inner;
    expect(ids(await collection.find({}))).toEqual([]);
  });

  it('is refused in a dry run', async () => {
    await expect(runDry('a test', () => open(memories).insertMany([memory('m1')]))).rejects.toThrow(UnitOfWorkRefusedError);
    expect(ids(await open(memories).find({}))).toEqual([]);
  });
});

defineFence({
  name: 'the parts of the table layer that are for the collection alone',
  door: '`unitOfWork` (lib/database/unit-of-work.ts), and `readTable` and `tx.table` (lib/database/table.ts)',
  roots: ['lib', 'server'],
  sees: ['lib/database/backends/sqlite/backend.ts', 'lib/database/unit-of-work.ts'],
  find: [/\b(?:unitOfWorkOn|decodeRowLeniently|selectAllStatement)\s*[<(]/],
  allowed: {
    'lib/database/backends/sqlite/backend.ts#insertMany': 'the collection, on the connection it was made with',
    'lib/database/backends/sqlite/backend.ts#hydrate': 'the collection reads leniently until it goes',
    'lib/database/backends/sqlite/query-translator.ts#buildSelectQuery': "the collection's select",
    'lib/database/table-codec.ts#decodeRowLeniently': 'the function itself, declared',
    'lib/database/table-sql.ts#selectAllStatement': 'the function itself, declared',
    'lib/database/unit-of-work.ts#unitOfWorkOn': 'the function itself, declared',
  },
  catches: [
    "unitOfWorkOn(db, 'main', 'Harbor clean-up', () => 1);",
    'const { row } = decodeRowLeniently(plan, stored);',
  ],
  passes: ["unitOfWork('main', 'Harbor clean-up', () => 1);", 'const { row } = decodeRow(plan, stored, columns);'],
});
