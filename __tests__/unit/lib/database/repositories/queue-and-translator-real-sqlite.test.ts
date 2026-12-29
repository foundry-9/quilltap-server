/**
 * Refactor 4.13 (queue and query translator), against a real in-memory SQLite
 * database. The repositories' collections are real `SQLiteCollection`s over
 * tables built from the Zod schemas, so every filter here runs as SQL — the
 * mocked-collection suites are how these defects survived.
 *
 *   - #192: memory text search with punctuation, `%` and `_` in the query.
 *   - #194: DEAD jobs are stamped `completedAt` and reaped; a stuck job at its
 *     last attempt goes to DEAD, not FAILED.
 *   - #394: a full reindex removes superseded embedding jobs rather than
 *     leaving them DEAD.
 *   - An embedding job's write lands only if the chunk still holds the text
 *     it embedded (a re-render in between must not get the old vector).
 *   - A sort on a field that is not a column throws instead of returning
 *     unsorted rows, and `safeQuery`'s fallback does not hide it.
 *   - Refactor 5.1 S3.P3: a filter, update or insert that would be answered
 *     wrongly without failing is refused instead.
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

import { BackgroundJobsRepository } from '@/lib/database/repositories/background-jobs.repository';
import { MemoriesRepository } from '@/lib/database/repositories/memories.repository';
import { ConversationChunksRepository } from '@/lib/database/repositories/conversation-chunks.repository';
import { SQLiteCollection } from '@/lib/database/backends/sqlite/backend';
import type { TypedQueryFilter, UpdateSpec } from '@/lib/database/interfaces';
import { QueryTranslationError } from '@/lib/database/query-translation-error';
import { safeQuery } from '@/lib/database/repositories/safe-query';
import { embeddedMemoryHash, embeddedTextHash } from '@/lib/database/embedded-text-hash';

// The jest moduleNameMapper mocks bare `better-sqlite3`; require the real
// binding by absolute path so this suite runs actual SQL.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

// Creates stamp the single user's id (refactor 4.17 data-model leftovers, Phase 8), so the suite's rows belong to that user.
const USER = SINGLE_USER_ID;
const CHARACTER = '55555555-5555-4555-8555-555555555555';

beforeEach(() => {
  mockDb = new Database(':memory:');
  mockSchemas.clear();
});

afterEach(() => mockDb.close());

function newJob(repo: BackgroundJobsRepository, overrides: Record<string, unknown> = {}) {
  const now = new Date().toISOString();
  return repo.create({
    userId: USER,
    type: 'TITLE_UPDATE',
    status: 'PENDING',
    payload: { chatId: 'c1' },
    priority: 0,
    attempts: 0,
    maxAttempts: 3,
    lastError: null,
    scheduledAt: now,
    startedAt: null,
    completedAt: null,
    ...overrides,
  } as Parameters<BackgroundJobsRepository['create']>[0]);
}

describe('finished jobs are reaped (#194)', () => {
  it('every path to DEAD stamps completedAt, so the reaper takes the row', async () => {
    const repo = new BackgroundJobsRepository();
    const exhausted = await newJob(repo, { attempts: 3, status: 'PROCESSING' });
    const cancelled = await newJob(repo);

    await repo.markFailed(exhausted.id, 'boom');
    await repo.cancel(cancelled.id);

    for (const id of [exhausted.id, cancelled.id]) {
      const job = await repo.findById(id);
      expect(job?.status).toBe('DEAD');
      expect(job?.completedAt).toEqual(expect.any(String));
    }

    const future = new Date(Date.now() + 60_000);
    const reaped = await repo.cleanupOldJobsByStatus(future, future);
    expect(reaped.dead).toBe(2);
    expect(await repo.findById(exhausted.id)).toBeNull();
  });

  it('a full reindex removes superseded embedding jobs instead of leaving them DEAD (#394)', async () => {
    const repo = new BackgroundJobsRepository();
    const pending = await newJob(repo, { type: 'EMBEDDING_GENERATE', payload: { entityId: 'e1' } });
    const processing = await newJob(repo, { type: 'EMBEDDING_GENERATE', payload: { entityId: 'e2' } });
    await repo.update(processing.id, { status: 'PROCESSING' });
    const finished = await newJob(repo, { type: 'EMBEDDING_GENERATE', payload: { entityId: 'e3' }, status: 'PROCESSING' });
    await repo.markCompleted(finished.id);
    const otherType = await newJob(repo);

    const removed = await repo.deleteByTypesAndStatuses(['EMBEDDING_GENERATE'], ['PENDING', 'FAILED', 'PROCESSING']);

    expect(removed).toBe(2);
    expect(await repo.findById(pending.id)).toBeNull();
    expect(await repo.findById(processing.id)).toBeNull();
    expect((await repo.findById(finished.id))?.status).toBe('COMPLETED');
    expect(await repo.findById(otherType.id)).not.toBeNull();
    // A still-running handler's late completion is a no-op on the removed row.
    expect(await repo.markCompleted(processing.id)).toBeNull();
  });

  it('a retry is not finished: FAILED with attempts left keeps completedAt null', async () => {
    const repo = new BackgroundJobsRepository();
    const job = await newJob(repo, { attempts: 1, status: 'PROCESSING' });
    await repo.markFailed(job.id, 'transient');
    const after = await repo.findById(job.id);
    expect(after?.status).toBe('FAILED');
    expect(after?.completedAt ?? null).toBeNull();
  });

  it('resetStuckJobs sends a job at its last attempt to DEAD and the rest to FAILED', async () => {
    const repo = new BackgroundJobsRepository();
    const longAgo = new Date(Date.now() - 60 * 60_000).toISOString();
    const last = await newJob(repo, { status: 'PROCESSING', attempts: 3, startedAt: longAgo });
    const retry = await newJob(repo, { status: 'PROCESSING', attempts: 1, startedAt: longAgo });

    expect(await repo.resetStuckJobs(10)).toBe(2);
    const lastAfter = await repo.findById(last.id);
    expect(lastAfter?.status).toBe('DEAD');
    expect(lastAfter?.completedAt).toEqual(expect.any(String));
    expect((await repo.findById(retry.id))?.status).toBe('FAILED');
  });

  it('findAbsorbers reads by status and payload field, past any row window', async () => {
    const repo = new BackgroundJobsRepository();
    for (let i = 0; i < 120; i++) await newJob(repo, { payload: { chatId: `other-${i}` } });
    const target = await newJob(repo, { payload: { chatId: 'c1' } });
    await newJob(repo, { status: 'PROCESSING', payload: { chatId: 'c1' } });

    const pending = await repo.findAbsorbers('TITLE_UPDATE', ['PENDING'], { payloadField: 'chatId', payloadValue: 'c1' });
    expect(pending.map(j => j.id)).toEqual([target.id]);
    const active = await repo.findAbsorbers('TITLE_UPDATE', ['PENDING', 'PROCESSING'], { payloadField: 'chatId', payloadValue: 'c1' });
    expect(active).toHaveLength(2);
  });
});

describe("a waiting job's payload is replaced only while it waits (#901)", () => {
  const newer = { chatId: 'c1', imageProfileId: 'profile-y', equippedSlotsOverride: { top: ['coat'] } };

  it.each(['PENDING', 'HELD'] as const)('writes the payload of a %s row and nothing else', async (status) => {
    const repo = new BackgroundJobsRepository();
    const job = await newJob(repo, { status, payload: { chatId: 'c1', imageProfileId: 'profile-x' } });

    expect(await repo.updateQueuedPayload(job.id, status, newer)).toBe(true);

    const after = await repo.findById(job.id);
    expect(after?.payload).toEqual(newer);
    expect(after).toMatchObject({ status, attempts: job.attempts, scheduledAt: job.scheduledAt });
  });

  it('leaves a job that was claimed or released since it was read', async () => {
    const repo = new BackgroundJobsRepository();
    const running = await newJob(repo, { status: 'PROCESSING' });
    const released = await newJob(repo);

    expect(await repo.updateQueuedPayload(running.id, 'PENDING', newer)).toBe(false);
    expect(await repo.updateQueuedPayload(released.id, 'HELD', newer)).toBe(false);

    for (const id of [running.id, released.id]) expect((await repo.findById(id))?.payload).toEqual({ chatId: 'c1' });
  });
});

describe('memory text search is literal (#192)', () => {
  async function seed(repo: MemoriesRepository, content: string, keywords: string[] = []) {
    return repo.create({
      characterId: CHARACTER,
      content,
      summary: content,
      keywords,
      tags: [],
      importance: 0.5,
      source: 'MANUAL',
    } as unknown as Parameters<MemoriesRepository['create']>[0]);
  }

  it('finds punctuation, % and _ as typed', async () => {
    const repo = new MemoriesRepository();
    const darcy = await seed(repo, 'Mr. Darcy (the elder) came to Pemberley');
    const plain = await seed(repo, 'Mrs Darcy stayed home');
    const percent = await seed(repo, 'The wager was 100% certain', ['odds_on']);

    expect(await repo.findIdsByContent(CHARACTER, 'Mr. Darcy (the elder)', { hotOnly: false })).toEqual([darcy.id]);
    // A `.` used to be a one-character wildcard and match "Mrs".
    expect(await repo.findIdsByContent(CHARACTER, 'Mr.', { hotOnly: false })).toEqual([darcy.id]);
    expect(await repo.findIdsByContent(CHARACTER, '100%', { hotOnly: false })).toEqual([percent.id]);
    expect((await repo.findMemoriesWithText(CHARACTER, null, 'odds_on')).map(m => m.id)).toEqual([percent.id]);
    expect(await repo.findMemoriesWithText(CHARACTER, null, 'odds-on')).toEqual([]);
    expect((await repo.findMemoriesWithText(CHARACTER, null, 'darcy')).map(m => m.id).sort())
      .toEqual([darcy.id, plain.id].sort());
  });
});

describe('a sort on a field that is not a column', () => {
  it('throws through a safeQuery fallback instead of looking like "no rows"', async () => {
    const repo = new MemoriesRepository();
    await expect(
      repo.findByCharacterIdPaginated(CHARACTER, { limit: 10, offset: 0, sortBy: 'notAColumn' })
    ).rejects.toThrow(QueryTranslationError);
  });
});

// J4: Search & Replace's memory reads must not answer [] for a failed read.
describe('the memory reads Search & Replace uses are strict', () => {
  it('findMemoriesWithText and findAllOrThrow throw when the collection cannot be read', async () => {
    const repo = new MemoriesRepository();
    jest
      .spyOn(repo as unknown as { getCollection: () => Promise<unknown> }, 'getCollection')
      .mockRejectedValue(new Error('database is locked'));
    await expect(repo.findMemoriesWithText(null, null, 'darcy')).rejects.toThrow('database is locked');
    await expect(repo.findAllOrThrow()).rejects.toThrow('database is locked');
  });
});

describe('an embedding write is conditional on the text it embedded', () => {
  it('applies to unchanged text, skips rewritten or deleted chunks', async () => {
    const repo = new ConversationChunksRepository();
    const chunk = await repo.create({
      chatId: '66666666-6666-4666-8666-666666666666',
      interchangeIndex: 0,
      content: 'old text',
      participantNames: [],
      messageIds: [],
      embedding: null,
    });
    const embeddedHash = embeddedTextHash('old text');

    // A re-render rewrites the chunk while the job is out at the provider.
    await repo.update(chunk.id, { content: 'new text' });
    expect(await repo.updateEmbedding(chunk.id, new Float32Array([1, 0]), { expectedTextHash: embeddedHash })).toBe(false);
    expect((await repo.findById(chunk.id))?.embedding ?? null).toBeNull();

    // The job the rewrite enqueued embeds the new text and lands.
    expect(await repo.updateEmbedding(chunk.id, new Float32Array([0, 1]), { expectedTextHash: embeddedTextHash('new text') })).toBe(true);
    expect(Array.from((await repo.findById(chunk.id))!.embedding!)).toEqual([0, 1]);

    // A chunk deleted in the meantime is skipped, not an apply failure.
    await repo.delete(chunk.id);
    await expect(repo.updateEmbedding(chunk.id, new Float32Array([1, 1]), { expectedTextHash: embeddedHash })).resolves.toBe(false);
  });
});

describe('a memory vector is conditional on the memory it was made from (#907)', () => {
  const HOLDER = '66666666-6666-4666-8666-666666666666';

  async function embedded(repo: MemoriesRepository) {
    return repo.create({
      characterId: HOLDER,
      summary: 'The ferry timetable',
      content: 'The last ferry leaves at nine.',
      keywords: [],
      tags: [],
      importance: 0.5,
      source: 'AUTO',
      embedding: new Float32Array([1, 0]),
    } as unknown as Parameters<MemoriesRepository['create']>[0]);
  }
  const vectorOf = async (repo: MemoriesRepository, id: string) => Array.from((await repo.findById(id))!.embedding!);

  it('lands on the unchanged memory, whatever else about it changed', async () => {
    const repo = new MemoriesRepository();
    const memory = await embedded(repo);
    await repo.update(memory.id, { importance: 0.9 });

    const written = await repo.updateForCharacter(HOLDER, memory.id, { embedding: new Float32Array([0, 1]) }, {
      expectedTextHash: embeddedMemoryHash(memory),
    });

    expect(written?.id).toBe(memory.id);
    expect(await vectorOf(repo, memory.id)).toEqual([0, 1]);
  });

  it.each([
    ['content', { content: 'The last ferry leaves at ten.' }],
    ['summary', { summary: 'The new ferry timetable' }],
    ['event time', { occurredAt: '2026-07-14T12:00:00.000Z' }],
    ['narrative time', { narrativeTime: 'the first day of spring' }],
    ['entities', { entities: ['Gullhaven'] }],
  ])('writes nothing once the %s changed', async (_what, change) => {
    const repo = new MemoriesRepository();
    const memory = await embedded(repo);
    await repo.update(memory.id, change);

    const written = await repo.updateForCharacter(HOLDER, memory.id, { embedding: new Float32Array([0, 1]) }, {
      expectedTextHash: embeddedMemoryHash(memory),
    });

    expect(written).toBeNull();
    expect(await vectorOf(repo, memory.id)).toEqual([1, 0]);
  });

  it('is unconditional without a hash', async () => {
    const repo = new MemoriesRepository();
    const memory = await embedded(repo);
    await repo.updateForCharacter(HOLDER, memory.id, { content: 'Rewritten.', embedding: new Float32Array([0, 1]) });
    expect(await vectorOf(repo, memory.id)).toEqual([0, 1]);
  });
});

describe('the filter layer refuses what it would answer wrongly', () => {
  type Row = { id: string; name: string | null; n: number; tags: string[]; seats: Array<{ seatId?: string | null }>; note?: string };
  type Filter = TypedQueryFilter<Row>;
  let lamps: SQLiteCollection<Row>;

  const idsLeft = () => (mockDb.prepare('SELECT id FROM lamps ORDER BY id').all() as Array<{ id: string }>).map(r => r.id);
  const found = async (filter: unknown) => (await lamps.find(filter as Filter)).map(r => r.id).sort();
  const row = (id: string, extra: Partial<Row> = {}): Row => ({ id, name: 'brass', n: 0, tags: [], seats: [], ...extra });

  beforeEach(async () => {
    mockDb.exec('CREATE TABLE lamps (id TEXT PRIMARY KEY, name TEXT, n INTEGER, tags TEXT, seats TEXT, note TEXT)');
    lamps = new SQLiteCollection<Row>(mockDb, 'lamps', ['tags', 'seats'], ['seats']);
    await lamps.insertOne(row('a', { tags: ['lit'], seats: [{ seatId: 's1' }] }));
    await lamps.insertOne(row('b', { seats: [{ seatId: null }] }));
    await lamps.insertOne(row('c', { name: null }));
  });

  describe('undefined as a filter value', () => {
    it.each<[string, unknown]>([
      ['the value', { name: undefined }],
      ['beside a good field', { id: 'a', name: undefined }],
      ['an operand', { name: { $eq: undefined } }],
      ['a $ne operand', { name: { $ne: undefined } }],
      ['a range operand', { n: { $lt: undefined } }],
      ['an $exists operand', { name: { $exists: undefined } }],
      ['an $in list', { name: { $in: ['tin', undefined] } }],
      ['a $nin list', { name: { $nin: ['tin', undefined] } }],
      ['inside $or', { $or: [{ id: 'a' }, { name: undefined }] }],
      ['inside $and', { $and: [{ name: undefined }] }],
      ['inside $not', { $not: { name: undefined } }],
      ['the value of $or', { $or: undefined }],
      ['a branch of $or', { $or: [undefined] }],
      ['a field of an object list', { 'seats.seatId': undefined }],
      ['the whole filter', undefined],
    ])('%s: the read and the delete are refused, and nothing is deleted', async (_where, filter) => {
      await expect(lamps.find(filter as Filter)).rejects.toThrow(QueryTranslationError);
      await expect(lamps.deleteMany(filter as Filter)).rejects.toThrow(QueryTranslationError);
      expect(idsLeft()).toEqual(['a', 'b', 'c']);
    });

    it('names the table and the field', async () => {
      await expect(lamps.find({ name: undefined } as Filter)).rejects.toThrow(/lamps.*"name"/);
    });

    it('null is still a null test, and a count with no filter still counts every row', async () => {
      expect(await found({ name: null })).toEqual(['c']);
      expect(await found({ name: { $in: ['tin', null] } })).toEqual(['c']);
      expect(await lamps.countDocuments()).toBe(3);
    });
  });

  it('an empty $or matches no row, on a delete as well', async () => {
    expect(await found({ $or: [] })).toEqual([]);
    expect((await lamps.deleteMany({ $or: [] })).deletedCount).toBe(0);
    expect(await found({ $or: [{ id: 'a' }, { id: 'c' }] })).toEqual(['a', 'c']);
  });

  it('an empty list as a value is refused; an empty $in still matches no row', async () => {
    await expect(lamps.find({ tags: [] })).rejects.toThrow(QueryTranslationError);
    await expect(lamps.deleteMany({ tags: [] })).rejects.toThrow(QueryTranslationError);
    expect(idsLeft()).toHaveLength(3);
    expect(await found({ tags: ['lit'] })).toEqual(['a']);
    expect(await found({ id: { $in: [] } })).toEqual([]);
  });

  // Every one of these matched each row, matched none, or failed in the driver
  // with an error a repository's fallback turns into "no rows".
  it.each<[string, unknown]>([
    ['an empty list against a field of an object list', { 'seats.seatId': [] }],
    ['a list against a field of an object list', { 'seats.seatId': ['s1'] }],
    ['$eq [] against a field of an object list', { 'seats.seatId': { $eq: [] } }],
    ['$ne [] against a field of an object list', { 'seats.seatId': { $ne: [] } }],
    ['a list inside $in against a field of an object list', { 'seats.seatId': { $in: [['s1']] } }],
    ['$in with no list against a field of an object list', { 'seats.seatId': { $in: 's1' } }],
    ['$eq []', { name: { $eq: [] } }],
    ['$eq [] on a list column', { tags: { $eq: [] } }],
    ['$eq with a list', { name: { $eq: ['brass'] } }],
    ['$ieq []', { name: { $ieq: [] } }],
    ['$ne []', { name: { $ne: [] } }],
    ['$gt []', { n: { $gt: [] } }],
    ['$gte []', { n: { $gte: [] } }],
    ['$lt []', { n: { $lt: [] } }],
    ['$lte []', { n: { $lte: [] } }],
    ['$like []', { name: { $like: [] } }],
    ['$regex []', { name: { $regex: [] } }],
    ['an object as a value', { name: {} }],
    ['a Date as an operand', { name: { $lt: new Date(0) } }],
    ['$in with no list', { name: { $in: 'brass' } }],
    ['$nin with no list', { name: { $nin: 'x' } }],
    ['$nin with null', { name: { $nin: null } }],
    ['a list inside $in', { name: { $in: [['brass']] } }],
    ['a list inside $in on a list column', { tags: { $in: [['lit']] } }],
    ['$nin on a list column', { tags: { $nin: ['lit'] } }],
    ['a list against a plain column', { name: ['brass'] }],
    ['a list against a nested field', { 'tags.x': ['a'] }],
    ['a list holding something other than text', { tags: [1] }],
    ['an empty $expr', { $expr: {} }],
    ['two comparisons in one $expr', { $expr: { $eq: ['$n', '$n'], $lt: ['$n', '$n'] } }],
  ])('%s is refused, and a fallback does not hide it', async (_what, filter) => {
    await expect(safeQuery(() => lamps.find(filter as Filter), 'lamps', {}, [])).rejects.toThrow(QueryTranslationError);
    await expect(safeQuery(() => lamps.deleteMany(filter as Filter), 'lamps', {}, null)).rejects.toThrow(QueryTranslationError);
    expect(idsLeft()).toEqual(['a', 'b', 'c']);
  });

  it('an empty $in and $nin keep their meaning, and a boolean is bound as SQLite stores it', async () => {
    expect(await found({ 'seats.seatId': { $in: [] } })).toEqual([]);
    expect(await found({ name: { $nin: [] } })).toEqual(['a', 'b', 'c']);
    mockDb.exec(`UPDATE lamps SET seats = '[{"taken":true}]', tags = '[true]' WHERE id = 'c'`);
    expect(await found({ 'seats.taken': true })).toEqual(['c']);
    expect(await found({ 'seats.taken': { $in: [true] } })).toEqual(['c']);
    expect(await found({ tags: { $in: [true] } })).toEqual(['c']);
  });

  describe('a field that is not a column', () => {
    it.each<[string, () => Promise<unknown>]>([
      ['a find', () => lamps.find({ nmae: 'brass' } as unknown as Filter)],
      ['a count', () => lamps.countDocuments({ nmae: 'brass' } as unknown as Filter)],
      ['a nested field of no column', () => lamps.find({ 'payload.chatId': 'x' } as unknown as Filter)],
      ['a nested field of a plain column', () => lamps.find({ 'name.first': 'x' } as unknown as Filter)],
      ['inside $or', () => lamps.find({ $or: [{ id: 'a' }, { nmae: 'x' }] } as unknown as Filter)],
      ['inside $expr', () => lamps.find({ $expr: { $lt: ['$n', '$maxN'] } } as unknown as Filter)],
      ['an unknown logical operator', () => lamps.find({ $nor: [{ id: 'a' }] } as unknown as Filter)],
      ['a delete', () => lamps.deleteMany({ nmae: 'brass' } as unknown as Filter)],
      ['a $set', () => lamps.updateMany({ id: 'a' }, { $set: { nmae: 'tin' } } as unknown as UpdateSpec<Row>)],
      ['a plain update', () => lamps.updateOne({ id: 'a' }, { nmae: 'tin' } as unknown as UpdateSpec<Row>)],
      ['an $inc', () => lamps.findOneAndUpdate({ id: 'a' }, { $inc: { count: 1 } } as unknown as UpdateSpec<Row>)],
      ['a field beside an operator', () => lamps.updateMany({ id: 'a' }, { $set: { n: 1 }, name: 'tin' } as unknown as UpdateSpec<Row>)],
      ['an unknown update operator', () => lamps.updateMany({ id: 'a' }, { $set: { n: 1 }, $max: { n: 2 } } as unknown as UpdateSpec<Row>)],
    ])('%s is refused, and a fallback does not hide it', async (_what, run) => {
      await expect(safeQuery(run, 'lamps', {}, 'the fallback')).rejects.toThrow(QueryTranslationError);
      expect(idsLeft()).toHaveLength(3);
    });

    it('a column added after the first read is found', async () => {
      expect(await found({ name: 'brass' })).toEqual(['a', 'b']);
      mockDb.exec("ALTER TABLE lamps ADD COLUMN wick TEXT DEFAULT 'flat'");
      expect(await found({ wick: 'flat' })).toEqual(['a', 'b', 'c']);
    });

    it('a table that is not there is still the database error, not a refused filter', async () => {
      const gone = new SQLiteCollection<Row>(mockDb, 'gone');
      await expect(gone.find({ name: 'brass' }, { sort: { name: 1 } })).rejects.toThrow('no such table: gone');
    });
  });

  it.each<[string, unknown]>([
    ['null', { 'seats.seatId': null }],
    ['$eq null', { 'seats.seatId': { $eq: null } }],
    ['$ne null', { 'seats.seatId': { $ne: null } }],
    ['a null in $in', { 'seats.seatId': { $in: ['s1', null] } }],
  ])('%s against a field of an object list is refused', async (_what, filter) => {
    await expect(lamps.find(filter as Filter)).rejects.toThrow(QueryTranslationError);
    expect(await found({ 'seats.seatId': 's1' })).toEqual(['a']);
  });

  it('updateOne refuses a filter that matches two rows, before it writes', async () => {
    await expect(
      safeQuery(() => lamps.updateOne({ name: 'brass' }, { $set: { n: 9 } }), 'lamps', {}, null),
    ).rejects.toThrow(/lamps.*more than one row/);
    expect(mockDb.prepare('SELECT COUNT(*) AS c FROM lamps WHERE n = 9').get()).toEqual({ c: 0 });

    expect(await lamps.updateOne({ name: null }, { $set: { n: 9 } })).toMatchObject({ matchedCount: 1, modifiedCount: 1 });
    expect(await lamps.updateOne({ id: 'nobody' }, { $set: { n: 9 } })).toMatchObject({ matchedCount: 0, modifiedCount: 0 });
  });

  it('insertMany puts every value in its own column when the rows have different keys', async () => {
    const { insertedIds } = await lamps.insertMany([
      row('d', { note: 'trimmed' }),
      row('e'),
      { note: 'smoking', id: 'f', seats: [], tags: [], n: 3, name: 'tin' },
    ]);
    expect(insertedIds).toEqual(['d', 'e', 'f']);
    expect(mockDb.prepare("SELECT id, name, n, note FROM lamps WHERE id IN ('d', 'e', 'f') ORDER BY id").all()).toEqual([
      { id: 'd', name: 'brass', n: 0, note: 'trimmed' },
      { id: 'e', name: 'brass', n: 0, note: null },
      { id: 'f', name: 'tin', n: 3, note: 'smoking' },
    ]);
  });

  it('insertMany stores none of its rows when a later one fails', async () => {
    await expect(lamps.insertMany([row('d', { note: 'trimmed' }), row('a')])).rejects.toThrow('UNIQUE constraint failed');
    expect(idsLeft()).toEqual(['a', 'b', 'c']);
  });

  // Each reads first and writes second. A wait between the two let another
  // chain change the row, so the write landed on something it had not read.
  it.each<[string, () => Promise<unknown>]>([
    ['updateOne', () => lamps.updateOne({ id: 'a', name: 'brass' }, { $set: { n: 1 } })],
    ['findOneAndUpdate', () => lamps.findOneAndUpdate({ id: 'a', name: 'brass' }, { $set: { n: 1 } }, { returnDocument: 'before' })],
    ['deleteOne', () => lamps.deleteOne({ id: 'a', name: 'brass' })],
  ])('%s has finished before anything else can run', async (_what, run) => {
    const changesBefore = mockDb.prepare('SELECT total_changes() AS c').get() as { c: number };
    const pending = run();
    const changesNow = mockDb.prepare('SELECT total_changes() AS c').get() as { c: number };
    expect(changesNow.c).toBe(changesBefore.c + 1);
    await pending;
  });
});
