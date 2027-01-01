/**
 * A memory regenerate wipes nothing on a doubt (refactor 5.1, S1.P3 and S1.P29).
 *
 * Only a chat that is truly gone leaves orphan memories. A chat that is stored
 * and does not validate, or whose row or transcript could not be read, was
 * taken for one: `regenerate-all` sent it to the wipe, and the per-chat job
 * wiped it with nothing queued to write the memories again.
 *
 * Runs both handlers on the real repositories over in-memory databases, and
 * looks at the memory rows that are left. A failure is made as the real one
 * happens: a dropped table, a stored value that does not validate, or one
 * query that meets a lock.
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
/** Tables whose next collection read meets a lock, once each. */
const mockLockedReads: string[] = [];
/** Raw statements that meet a lock, for as long as they are listed. */
const mockLockedSql: Array<{ test(sql: string, params: unknown[]): boolean }> = [];
const mockLocked = () => Object.assign(new Error('database is locked'), { name: 'SqliteError', code: 'SQLITE_BUSY' });

jest.mock('@/lib/database/manager', () => {
  const { generateDDL, classifySchemaColumns } = jest.requireActual('@/lib/database/schema-translator');
  const { SQLiteCollection } = jest.requireActual('@/lib/database/backends/sqlite/backend');
  const collection = (name: string) => {
    const { jsonColumns, arrayColumns, booleanColumns } = classifySchemaColumns(name, mockSchemas.get(name));
    const real = new SQLiteCollection(mockDb, name, jsonColumns, arrayColumns, booleanColumns, ['embedding'], []);
    for (const method of ['find', 'findOne']) {
      const read = real[method].bind(real);
      real[method] = async (...args: unknown[]) => {
        const at = mockLockedReads.indexOf(name);
        if (at !== -1) {
          mockLockedReads.splice(at, 1);
          throw mockLocked();
        }
        return read(...args);
      };
    }
    return real;
  };
  return {
    ensureCollection: jest.fn(async (name: string, schema: z.ZodType) => {
      mockSchemas.set(name, schema);
      const isNew = mockDb.prepare('SELECT 1 FROM sqlite_master WHERE name = ?').get(name) === undefined;
      for (const sql of generateDDL(name, schema)) mockDb.exec(sql);
      // A column only the migrations make; saving a line counts it up.
      if (name === 'chats' && isNew) mockDb.exec('ALTER TABLE chats ADD COLUMN transcriptVersion INTEGER DEFAULT 0');
    }),
    rawQuery: jest.fn(async (sql: string, params: unknown[] = []) => {
      if (mockLockedSql.some((locked) => locked.test(sql, params))) throw mockLocked();
      return mockDb.prepare(sql).all(...params);
    }),
    getCollection: jest.fn(async (name: string) => collection(name)),
    getDatabaseAsync: jest.fn(async () => ({ getCollection: collection })),
  };
});

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/client'),
  getRawDatabase: () => mockDb,
}));

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }));
jest.mock('@/lib/background-jobs/queue-service', () => ({
  enqueueMemoryExtraction: jest.fn(async () => 'job'),
  enqueueMemoryRegenerateChat: jest.fn(async () => 'job'),
  isSceneCloseJobInFlight: jest.fn(async () => false),
}));
// The scene-close pass admits its memories here; what it retires is the real thing.
jest.mock('@/lib/memory/admission', () => ({
  admitConfirmedText: jest.fn(async () => ({ kind: 'admitted', outcome: {}, memory: { id: 'reinforced' } })),
  admissionInserted: jest.fn(() => false),
}));
jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('../../../helpers/memory-setting-getters').memorySettingGetters(),
}));
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }));

import { handleMemoryRegenerateAll } from '@/lib/background-jobs/handlers/memory-regenerate-all';
import { handleMemoryRegenerateChat } from '@/lib/background-jobs/handlers/memory-regenerate-chat';
import { enqueueMemoryExtraction, enqueueMemoryRegenerateChat } from '@/lib/background-jobs/queue-service';
import { retireChatMemories, retireMemories } from '@/lib/memory/retire';
import { removeLatestClose } from '@/lib/scene-close/service';
import { runSceneClosePass } from '@/lib/scene-close/pass';
import { AUTOMATIC_EPISODE_KEYWORD } from '@/lib/memory/origin-keywords';
import { getMemoryExtractionModeSettings } from '@/lib/instance-settings';
import { logger } from '@/lib/logger';
import { ensureCollection } from '@/lib/database/manager';
import { createRepositories } from '@/lib/database/repositories';
import { getRepositories } from '@/lib/repositories/factory';
import { ChatMessageRowSchema } from '@/lib/schemas/chat-message-row.types';
import { registerTextCodecFunction } from '@/lib/database/backends/sqlite/text-codec-function';
import { damageMemorySetting, MEMORY_SETTING_NAMES } from '../../../helpers/memory-setting-getters';
import { readError } from '../../../helpers/sqlite-fault';

// The jest moduleNameMapper mocks bare `better-sqlite3`; require the real
// binding by absolute path so this suite runs actual SQL.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const HOLDER = '55555555-5555-4555-8555-555555555555';
const SEAT = '66666666-6666-4666-8666-666666666666';
const PROFILE = '77777777-7777-4777-8777-777777777777';
const GONE = '88888888-8888-4888-8888-888888888888';
const NOW = '2026-01-01T00:00:00.000Z';

type Repos = ReturnType<typeof createRepositories>;
let repos: Repos;
/** Stands where the scene closes are read; a chat has none unless a test says so. */
let closes: Array<{ id: string }>;

beforeEach(async () => {
  jest.clearAllMocks();
  mockDb = new Database(':memory:');
  registerTextCodecFunction(mockDb);
  mockSchemas.clear();
  mockLockedReads.length = 0;
  mockLockedSql.length = 0;
  closes = [];
  repos = createRepositories();
  // The migrations make this one; no repository does.
  await ensureCollection('chat_messages', ChatMessageRowSchema);
  (getRepositories as jest.Mock).mockReturnValue({
    chats: repos.chats,
    memories: repos.memories,
    embeddingStatus: { deleteByEntityIds: jest.fn(async () => 0) },
    connections: { findById: jest.fn(async () => ({ id: PROFILE })), findAllOrThrow: jest.fn(async () => [{ id: PROFILE }]) },
    memoryExtractionCursors: {
      clearForChat: jest.fn(async () => 0), setCursor: jest.fn(async (_chatId: string, _pass: string, messageId: string) => messageId),
      findCursor: jest.fn(async () => null), clearCursor: jest.fn(async () => null),
    },
    chatSceneCloses: {
      findByChatId: jest.fn(async () => closes),
      findById: jest.fn(async (id: string) => closes.find((close) => close.id === id) ?? null),
      delete: jest.fn(async (id: string) => { closes = closes.filter((close) => close.id !== id); }),
    },
    characters: { findByIdRaw: jest.fn(async (id: string) => ({ id, archivedAt: null })) },
    backgroundJobs: { findAbsorbers: jest.fn(async () => []), deleteChatExtractions: jest.fn(async () => 0) },
  });
});

afterEach(() => mockDb.close());

async function newChat(lines = 2): Promise<string> {
  const chat = await repos.chats.create({
    title: 'The fair', tags: [], contextSummary: null,
    participants: [{
      id: SEAT, type: 'CHARACTER', characterId: HOLDER, controlledBy: 'llm', connectionProfileId: PROFILE,
      displayOrder: 0, isActive: true, createdAt: NOW, updatedAt: NOW,
    }],
  } as never);
  for (let i = 0; i < lines; i++) {
    await repos.chats.addMessage(chat.id, {
      type: 'message', id: crypto.randomUUID(), role: i % 2 ? 'ASSISTANT' : 'USER', content: `Line ${i}`,
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), attachments: [],
      ...(i % 2 ? { participantId: SEAT } : {}),
    } as never);
  }
  return chat.id;
}

async function remember(chatId: string, extra: Record<string, unknown> = {}): Promise<string> {
  const row = await repos.memories.create({
    characterId: HOLDER, chatId, content: 'Ada likes hoopla.', summary: 'Hoopla.', keywords: [], tags: [],
    importance: 0.5, source: 'AUTO', ...extra,
  } as never);
  return row.id;
}

const memoryCount = () => (mockDb.prepare('SELECT COUNT(*) AS n FROM memories').get() as { n: number }).n;
/** A stored value the schema refuses: the row is there and does not validate. */
const spoil = (chatId: string) =>
  expect(mockDb.prepare(`UPDATE chats SET createdAt = 'last Tuesday' WHERE id = ?`).run(chatId).changes).toBe(1);
/** The same, of a memory. */
const spoilMemory = (id: string) =>
  expect(mockDb.prepare(`UPDATE memories SET importance = 'a great deal' WHERE id = ?`).run(id).changes).toBe(1);
const memoryIds = () =>
  (mockDb.prepare('SELECT id FROM memories').all() as Array<{ id: string }>).map((row) => row.id).sort();
/** Lock the first raw statement that matches, and no other. */
const lockOnce = (sql: RegExp) => {
  let met = false;
  mockLockedSql.push({ test: (statement) => !met && (met = sql.test(statement)) });
};
/** The read of a chat's memories that a wipe goes by. */
const CHAT_MEMORIES_SQL = /FROM memories\s+WHERE chatId = \?/;
const lineIds = async (chatId: string) => (await repos.chats.getMessages(chatId)).map((message) => message.id);
/** The chat's one scene close, ending at `throughMessageId`. */
function closeThrough(chatId: string, throughMessageId: string, record: unknown[] = []): string {
  const id = crypto.randomUUID();
  closes = [{ id, chatId, seq: 1, kind: 'filed', throughMessageId, throughAt: NOW, title: 'The fair', record } as { id: string }];
  return id;
}
const episode = { kind: 'episodic', keywords: [AUTOMATIC_EPISODE_KEYWORD] };
const regenerate = (chatId: string) =>
  handleMemoryRegenerateChat({ id: 'job-1', payload: { chatId, connectionProfileId: PROFILE } } as never);
const regenerateAll = () =>
  handleMemoryRegenerateAll({ id: 'job-2', payload: { standardProfileId: PROFILE, dangerousProfileId: PROFILE } } as never);
const queuedChats = () => (enqueueMemoryRegenerateChat as jest.Mock).mock.calls.map(([p]) => p.chatId);

describe('regenerating one chat', () => {
  it('wipes the memories of a chat that is truly gone, and queues nothing', async () => {
    await newChat();
    await remember(GONE);

    await regenerate(GONE);

    expect(memoryCount()).toBe(0);
    expect(enqueueMemoryExtraction).not.toHaveBeenCalled();
  });

  it('wipes and rebuilds a chat that reads', async () => {
    const chatId = await newChat();
    await remember(chatId);

    await regenerate(chatId);

    expect(memoryCount()).toBe(0);
    expect(enqueueMemoryExtraction).toHaveBeenCalled();
  });

  it('removes nothing for a chat whose row does not validate', async () => {
    const chatId = await newChat();
    await remember(chatId);
    spoil(chatId);

    await expect(regenerate(chatId)).rejects.toThrow(/could not be read/);
    expect(memoryCount()).toBe(1);
  });

  it('removes nothing when one read of the chat meets a lock', async () => {
    const chatId = await newChat();
    await remember(chatId);
    mockLockedReads.push('chats');

    await expect(regenerate(chatId)).rejects.toThrow(/could not be read/);
    expect(memoryCount()).toBe(1);
  });

  it('removes nothing when it cannot tell whether the chat is there', async () => {
    const chatId = await newChat();
    await remember(chatId);
    mockDb.exec('DROP TABLE chats');

    await expect(regenerate(chatId)).rejects.toThrow(/could not be read/);
    expect(memoryCount()).toBe(1);
  });

  it('removes nothing when the extraction setting cannot be read (S1.P14)', async () => {
    const chatId = await newChat();
    await remember(chatId);
    jest.mocked(getMemoryExtractionModeSettings).mockRejectedValueOnce(readError('instance_settings'));

    await expect(regenerate(chatId)).rejects.toMatchObject({ code: 'READ_FAILED' });
    expect(memoryCount()).toBe(1);
    expect(enqueueMemoryExtraction).not.toHaveBeenCalled();
  });

  // Every rebuild job reads the five together, so any one of them stops it.
  it.each(MEMORY_SETTING_NAMES)('removes nothing when %s is damaged (S1.P14)', async (setting) => {
    const chatId = await newChat();
    await remember(chatId);
    damageMemorySetting(setting);

    await expect(regenerate(chatId)).rejects.toMatchObject({ name: 'InvalidSettingError', key: setting });
    expect(memoryCount()).toBe(1);
    expect(enqueueMemoryExtraction).not.toHaveBeenCalled();
  });

  it('removes nothing when the transcript cannot be read', async () => {
    const chatId = await newChat();
    await remember(chatId);
    mockLockedReads.push('chat_messages');

    await expect(regenerate(chatId)).rejects.toThrow(/locked/);
    expect(memoryCount()).toBe(1);
    expect(enqueueMemoryExtraction).not.toHaveBeenCalled();
  });

  it('removes nothing when no line of a chat that has lines can be read', async () => {
    const chatId = await newChat();
    await remember(chatId);
    mockDb.prepare(`UPDATE chat_messages SET role = 'nobody' WHERE chatId = ?`).run(chatId);

    await expect(regenerate(chatId)).rejects.toThrow(/transcript/);
    expect(memoryCount()).toBe(1);
  });

  it('still wipes a chat that has no lines', async () => {
    const chatId = await newChat(0);
    await remember(chatId);

    await regenerate(chatId);

    expect(memoryCount()).toBe(0);
  });

  it('removes nothing when the memories a scene close keeps cannot be read', async () => {
    const chatId = await newChat();
    await remember(chatId);
    closes = [{ id: crypto.randomUUID(), throughMessageId: 'm' } as { id: string }];
    // Once, so that the wipe's own read would go through.
    lockOnce(CHAT_MEMORIES_SQL);

    await expect(regenerate(chatId)).rejects.toThrow(/locked/);
    expect(memoryCount()).toBe(1);
  });

  it('queues no rebuild over memories it could not list', async () => {
    const chatId = await newChat();
    await remember(chatId);
    lockOnce(CHAT_MEMORIES_SQL);

    await expect(regenerate(chatId)).rejects.toThrow(/locked/);
    expect(memoryCount()).toBe(1);
    expect(enqueueMemoryExtraction).not.toHaveBeenCalled();
  });
});

describe('a memory whose row does not validate', () => {
  it('goes with the rest of its chat when the chat is wiped', async () => {
    const chatId = await newChat();
    await remember(chatId);
    spoilMemory(await remember(chatId));

    const report = await retireChatMemories(chatId);

    expect(report).toMatchObject({ retired: 2, spared: 0 });
    expect(memoryIds()).toEqual([]);
    expect(await repos.memories.countByChatId(chatId)).toBe(0);
  });

  it.each([
    ['written by hand', { source: 'MANUAL' }, 'importance', 'a great deal'],
    ['whose source cannot be told', {}, 'source', 'somebody'],
    ['whose tier cannot be told', {}, 'tier', 'lukewarm'],
  ])('is spared by a chat wipe when it is one %s', async (_what, extra, column, value) => {
    const chatId = await newChat();
    const id = await remember(chatId, extra);
    mockDb.prepare(`UPDATE memories SET ${column} = ? WHERE id = ?`).run(value, id);

    expect(await retireChatMemories(chatId)).toMatchObject({ retired: 0, spared: 1 });
    expect(memoryIds()).toEqual([id]);
  });

  it('goes with the scene close that wrote it when the close is removed', async () => {
    const chatId = await newChat();
    const [, last] = await lineIds(chatId);
    const sceneCloseId = closeThrough(chatId, last);
    await remember(chatId, { sceneCloseId, sourceMessageId: last });
    spoilMemory(await remember(chatId, { sceneCloseId, sourceMessageId: last }));
    const other = await remember(chatId);

    await removeLatestClose(chatId);

    expect(memoryIds()).toEqual([other]);
    expect(closes).toEqual([]);
  });

  it.each([
    ['its memories', () => lockOnce(CHAT_MEMORIES_SQL)],
    ['the episodes its holders keep', () => mockLockedReads.push('memories')],
  ])('a close and its memories stay when %s cannot be read', async (_what, lock) => {
    const chatId = await newChat();
    const [, last] = await lineIds(chatId);
    const sceneCloseId = closeThrough(chatId, last);
    const id = await remember(chatId, { sceneCloseId });
    lock();

    await expect(removeLatestClose(chatId)).rejects.toThrow(/locked/);
    expect(memoryIds()).toEqual([id]);
    expect(closes).toHaveLength(1);
  });

  it('is retired with the other episodes that a scene close replaces', async () => {
    const chatId = await newChat();
    const [, last] = await lineIds(chatId);
    const sceneCloseId = closeThrough(chatId, last, [
      { text: 'Ada won the hoopla.', lead: 'Hoopla', lastMessageId: last, witnessCharacterIds: [HOLDER] },
    ]);
    await remember(chatId, { ...episode, sourceMessageId: last });
    spoilMemory(await remember(chatId, { ...episode, sourceMessageId: last }));

    expect(await runSceneClosePass(sceneCloseId, { id: 'job-close', attempts: 1, createdAt: new Date().toISOString() })).toMatchObject({ admitted: 1, episodesRetired: 2 });
    expect(memoryIds()).toEqual([]);
  });

  it.each([
    ['importance', 'a great deal'],
    ['keywords', '["automatic epis'],
    ['kind', 'episodical'],
  ])('is kept by a regenerate when it is an episode inside a remembered close (damaged %s)', async (column, value) => {
    const chatId = await newChat(4);
    const [, inside, , after] = await lineIds(chatId);
    const sceneCloseId = closeThrough(chatId, inside);
    const written = await remember(chatId, { kind: 'episodic', sceneCloseId, sourceMessageId: inside });
    const kept = await remember(chatId, { ...episode, sourceMessageId: inside });
    const later = await remember(chatId, { ...episode, sourceMessageId: after });
    for (const id of [kept, later]) mockDb.prepare(`UPDATE memories SET ${column} = ? WHERE id = ?`).run(value, id);

    await regenerate(chatId);

    expect(memoryIds()).toEqual([written, kept].sort());
  });

  it.each([
    ['kept by a regenerate when it is an automatic episode', episode, true],
    ['wiped by a regenerate when it is a turn memory', { kind: 'episodic' }, false],
  ])('that has a scene close beside it and a damaged source line is %s', async (_what, extra, stays) => {
    const chatId = await newChat();
    const [, last] = await lineIds(chatId);
    const written = await remember(chatId, { kind: 'episodic', sceneCloseId: closeThrough(chatId, last), sourceMessageId: last });
    const damaged = await remember(chatId, { ...extra, sourceMessageId: last });
    mockDb.prepare(`UPDATE memories SET sourceMessageId = 'x' WHERE id = ?`).run(damaged);

    await regenerate(chatId);

    expect(memoryIds()).toEqual([written, ...(stays ? [damaged] : [])].sort());
  });

  it('still marks its close as remembered, so a regenerate keeps the episodes the close stands for', async () => {
    const chatId = await newChat();
    const [, last] = await lineIds(chatId);
    const written = await remember(chatId, { kind: 'episodic', sceneCloseId: closeThrough(chatId, last), sourceMessageId: last });
    spoilMemory(written);
    const kept = await remember(chatId, { ...episode, sourceMessageId: last });

    await regenerate(chatId);

    expect(memoryIds()).toEqual([written, kept].sort());
  });
});

describe('regenerating every chat', () => {
  it('queues the chats that read and the ids whose chat is gone', async () => {
    const chatId = await newChat();
    await remember(chatId);
    await remember(GONE);

    await regenerateAll();

    expect(queuedChats()).toEqual([chatId, GONE]);
  });

  it('leaves a chat alone whose row does not validate', async () => {
    const readable = await newChat();
    const damaged = await newChat();
    await remember(damaged);
    await remember(GONE);
    spoil(damaged);

    await regenerateAll();

    expect(queuedChats()).toEqual([readable, GONE]);
  });

  it('names in the log every damaged chat it leaves alone', async () => {
    const damaged: string[] = [];
    for (let i = 0; i < 21; i++) {
      const chatId = await newChat(0);
      await remember(chatId);
      spoil(chatId);
      damaged.push(chatId);
    }

    await regenerateAll();

    const lines = (logger.warn as jest.Mock).mock.calls
      .map(([, fields]) => fields?.chatIds as string[] | undefined)
      .filter((ids): ids is string[] => Array.isArray(ids));
    expect(lines.flat().sort()).toEqual([...damaged].sort());
    expect(Math.max(...lines.map((ids) => ids.length))).toBeLessThanOrEqual(20);
  });

  it('fails, and queues nothing, when the list of chats cannot be read', async () => {
    const chatId = await newChat();
    await remember(chatId);
    mockLockedReads.push('chats');

    await expect(regenerateAll()).rejects.toThrow(/locked/);
    expect(queuedChats()).toEqual([]);
  });

  it('fails, and queues nothing, when it cannot tell which chats are there', async () => {
    const chatId = await newChat();
    await remember(chatId);
    await remember(GONE);
    jest.spyOn(repos.chats, 'findExistingIds').mockResolvedValueOnce(null);

    await expect(regenerateAll()).rejects.toThrow(/which chats/);
    expect(queuedChats()).toEqual([]);
  });

  it('fails when the chats that memories name cannot be listed', async () => {
    const chatId = await newChat();
    await remember(chatId);
    mockDb.exec('DROP TABLE memories');

    await expect(regenerateAll()).rejects.toThrow(/no such table/);
    expect(queuedChats()).toEqual([]);
  });
});

describe('retiring a digest when its members are in doubt', () => {
  /** A digest that `chatId` sourced, over cold members that another chat sourced. */
  async function newDigest(chatId: string, members = 1): Promise<{ digest: string; members: string[] }> {
    const digest = await remember(chatId, { source: 'CONSOLIDATED' });
    const ids: string[] = [];
    for (let i = 0; i < members; i++) ids.push(await remember(GONE, { tier: 'cold', supersededById: digest }));
    mockDb.prepare('UPDATE memories SET consolidatedFrom = ? WHERE id = ?').run(JSON.stringify(ids), digest);
    return { digest, members: ids };
  }
  /** Cut the digest's stored list of members short; it still names the first. */
  const truncateMembers = (digest: string, first: string) =>
    mockDb.prepare('UPDATE memories SET consolidatedFrom = ? WHERE id = ?').run(`["${first}","`, digest);

  it('a chat wipe keeps a digest whose surviving member does not validate', async () => {
    const chatId = await newChat();
    const { digest, members } = await newDigest(chatId);
    spoilMemory(members[0]);

    const report = await retireChatMemories(chatId);

    expect(report).toMatchObject({ retired: 0, sparedBy: { digest: 1 } });
    expect(memoryIds()).toEqual([digest, ...members].sort());
  });

  it('retiring one member keeps the digest while another, that does not validate, survives', async () => {
    const { digest, members } = await newDigest(await newChat(), 2);
    spoilMemory(members[1]);

    await retireMemories([members[0]], { reason: 'item-delete' });

    expect(memoryIds()).toEqual([digest, members[1]].sort());
  });

  it('retires a digest whose members are truly gone', async () => {
    const chatId = await newChat();
    const { members } = await newDigest(chatId);
    mockDb.prepare('DELETE FROM memories WHERE id = ?').run(members[0]);

    await retireChatMemories(chatId);

    expect(memoryIds()).toEqual([]);
  });

  it('removes nothing when the members cannot be read', async () => {
    const { digest, members } = await newDigest(await newChat(), 2);
    // Only the read that asks for the surviving member; every other one goes through.
    mockLockedReads.push('memories');
    mockLockedSql.push({
      test: (sql, params) => /SELECT id, characterId, source/.test(sql) && params.includes(members[1]),
    });

    await expect(retireMemories([members[0]], { reason: 'item-delete' })).rejects.toThrow(/locked/);
    expect(memoryIds()).toEqual([digest, ...members].sort());
  });

  it('retiring a member keeps a digest whose list of members does not parse', async () => {
    const { digest, members } = await newDigest(await newChat(), 2);
    truncateMembers(digest, members[0]);

    await retireMemories([members[0]], { reason: 'item-delete' });

    expect(memoryIds()).toEqual([digest, members[1]].sort());
  });

  it.each([
    ['is cut short', (first: string) => `["${first}","`],
    ['is not a list', (first: string) => `{"0":"${first}"}`],
  ])('a chat wipe keeps a digest whose list of members %s', async (_what, stored) => {
    const chatId = await newChat();
    const { digest, members } = await newDigest(chatId, 2);
    mockDb.prepare('UPDATE memories SET consolidatedFrom = ? WHERE id = ?').run(stored(members[0]), digest);

    expect(await retireChatMemories(chatId)).toMatchObject({ retired: 0, sparedBy: { digest: 1 } });
    expect(memoryIds()).toEqual([digest, ...members].sort());
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('list of members'), expect.objectContaining({ digestIds: [digest] }),
    );
  });

  it('a digest whose list of members does not parse can still be deleted by itself', async () => {
    const { digest, members } = await newDigest(await newChat(), 2);
    truncateMembers(digest, members[0]);

    await retireMemories([digest], { reason: 'item-delete' });

    expect(memoryIds()).toEqual([...members].sort());
  });

  it.each([
    ['the digests that name a memory', /json_each\(memories\.consolidatedFrom\)/],
    ['the members of a digest', /WHERE supersededById IN/],
  ])('writes nothing when %s cannot be listed', async (_what, sql) => {
    const { digest, members } = await newDigest(await newChat(), 2);
    const neighbour = await remember(GONE, { relatedMemoryIds: [members[0]] });
    mockLockedSql.push(sql);

    // 'retention' skips the last-member cascade, so only the link scrub reads these.
    await expect(retireMemories([members[0]], { reason: 'retention' })).rejects.toThrow(/locked/);
    expect(memoryIds()).toEqual([digest, neighbour, ...members].sort());
    expect(mockDb.prepare('SELECT relatedMemoryIds AS ids FROM memories WHERE id = ?').get(neighbour))
      .toEqual({ ids: JSON.stringify([members[0]]) });
  });
});
