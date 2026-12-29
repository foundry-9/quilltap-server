/**
 * A table's codecs come from the registry (refactor 5.1, S3.P7), so a
 * collection reads and writes its rows as values from the first call, whichever
 * backend it belongs to and whatever has or has not run before it. They used to
 * be learned by the backend: JSON and booleans when a repository first
 * "ensured" its table, embeddings and compressed text from a list by hand.
 *
 * Every read here is of a row that a repository wrote to a real instance.
 */

import '../../../helpers/real-instance-mocks';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import {
  closeDatabase, getCollection, getDatabase, initializeDatabase, resumeDatabase, suspendDatabase, withTransaction,
} from '@/lib/database/manager';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { planOf } from '@/lib/database/table-codec';
import { rowTable } from '@/lib/database/tables';
import { _resetRepositoriesForTesting, getRepositories } from '@/lib/repositories/factory';
import type { ChatDisguiseTimelineRow } from '@/lib/schemas/chat-disguise-timeline.types';
import type { ChatWardrobeHistoryRow } from '@/lib/schemas/chat-wardrobe-history.types';
import type { HeldMailRow } from '@/lib/schemas/held-mail.types';
import { makeEmptyEquippedSlots } from '@/lib/schemas/wardrobe.types';

const AT = '2026-05-04T10:00:00.000Z';
/** Long enough to be stored compressed. */
const LINE = 'The lamps along the harbor were lit one by one. '.repeat(12);
const VECTOR = [0.5, -0.25, 0.75, 0.125];
/** The stored vector is quantized. */
const NEARLY_VECTOR = VECTOR.map((value) => expect.closeTo(value, 1));

let instance: RealInstance;
let chatId: string;
let messageId: string;
let memoryId: string;
let chunkId: string;
const attachment = crypto.randomUUID();
const characterId = crypto.randomUUID();

const repos = () => getRepositories();
const db = () => getRawDatabase()!;
const stored = (table: string, id: string) => db().prepare(`SELECT * FROM "${table}" WHERE "id" = ?`).get(id) as Record<string, unknown>;
const readRow = async (table: string, id: string) =>
  (await (await getCollection<Record<string, unknown>>(table)).findOne({ id })) as Record<string, unknown>;

beforeAll(async () => {
  instance = await startRealInstance('qt-table-codecs', { template: true });
  chatId = (await repos().chats.create({ title: 'The harbor lamps', participants: [], tags: [] } as never)).id;
  messageId = crypto.randomUUID();
  await repos().chats.addMessage(chatId, {
    id: messageId, type: 'message', role: 'USER', content: LINE, attachments: [attachment],
    isSilentMessage: true, isEstablishedFact: false, createdAt: AT,
  } as never);
  memoryId = (await repos().memories.create({
    characterId, content: 'The lamps are lit at dusk.', summary: 'Lamps at dusk', keywords: ['lamps', 'dusk'],
    tags: [], importance: 0.5, embedding: new Float32Array(VECTOR), source: 'MANUAL',
  } as never)).id;
  chunkId = (await repos().conversationChunks.upsert({
    chatId, interchangeIndex: 0, content: LINE, participantNames: ['Ottoline'], messageIds: [messageId], embedding: null,
  } as never)).id;
  await repos().conversationChunks.updateEmbedding(chunkId, new Float32Array(VECTOR) as never);
}, 240_000);

afterAll(async () => { await instance?.stop(); });

/** One row of each kind of codec, read straight from its collection. */
async function expectValues(): Promise<void> {
  // The rows really are encoded, or reading them back would prove nothing.
  expect(stored('chat_messages', messageId)).toMatchObject({
    content: expect.any(Buffer), attachments: JSON.stringify([attachment]), isSilentMessage: 1, isEstablishedFact: 0,
  });
  expect(stored('memories', memoryId)).toMatchObject({ embedding: expect.any(Buffer), keywords: '["lamps","dusk"]' });

  expect(await readRow('chat_messages', messageId)).toMatchObject({
    content: LINE, attachments: [attachment], isSilentMessage: true, isEstablishedFact: false,
  });
  const memory = await readRow('memories', memoryId);
  expect(memory.keywords).toEqual(['lamps', 'dusk']);
  expect(Array.from(memory.embedding as Float32Array)).toEqual(NEARLY_VECTOR);
  const chunk = await readRow('conversation_chunks', chunkId);
  expect(chunk).toMatchObject({ content: LINE, participantNames: ['Ottoline'], messageIds: [messageId] });
  expect(Array.from(chunk.embedding as Float32Array)).toEqual(NEARLY_VECTOR);
}

describe('a collection has its codecs with nothing ensured first', () => {
  it('on a backend that has just been made', async () => {
    await closeDatabase();
    await initializeDatabase();
    await expectValues();
  });

  it('after the database was suspended and resumed', async () => {
    await closeDatabase();
    await initializeDatabase();
    await suspendDatabase();
    await resumeDatabase();
    await expectValues();
  });

  it('for a repository that outlived the backend it first ran against', async () => {
    const { chats, memories } = repos();
    await chats.getMessages(chatId);
    await memories.findById(memoryId);

    await closeDatabase();
    await initializeDatabase();

    expect(await chats.getMessages(chatId)).toEqual([expect.objectContaining({ content: LINE, attachments: [attachment] })]);
    expect(await memories.findById(memoryId)).toMatchObject({ keywords: ['lamps', 'dusk'] });
  });

  it('inside a transaction, for a filter on a list as well', async () => {
    await closeDatabase();
    await initializeDatabase();
    await withTransaction(async (collectionOf) => {
      const memories = collectionOf<Record<string, unknown>>('memories');
      const found = await memories.find({ keywords: { $in: ['dusk'] } } as never);
      expect(found.map((memory) => memory.id)).toEqual([memoryId]);
      expect(found[0].keywords).toEqual(['lamps', 'dusk']);
    });
  });

  it('and writes values as they are stored, also with no repository made', async () => {
    await closeDatabase();
    await initializeDatabase();
    const id = crypto.randomUUID();
    const messages = await getCollection<Record<string, unknown>>('chat_messages');
    await messages.insertOne({
      id, chatId, type: 'message', role: 'USER', content: LINE, attachments: [], isEstablishedFact: true, createdAt: AT,
    });
    expect(stored('chat_messages', id)).toMatchObject({ content: expect.any(Buffer), attachments: '[]', isEstablishedFact: 1 });
    await messages.deleteOne({ id });

    const memories = await getCollection<Record<string, unknown>>('memories');
    await memories.updateOne({ id: memoryId }, { $set: { embedding: new Float32Array(VECTOR), keywords: ['lamps', 'dusk'] } });
    expect(stored('memories', memoryId)).toMatchObject({ embedding: expect.any(Buffer), keywords: '["lamps","dusk"]' });
  });
});

describe('a table the registry does not have as rows of the main database', () => {
  it.each([
    ['is not registered', 'harbor_lamps', /harbor_lamps.*not registered/],
    ['has no row schema', 'instance_settings', /instance_settings.*no row schema/],
    ['is in another database', 'llm_logs', /llm_logs.*not registered/],
  ])('is refused when it %s', async (_why, table, message) => {
    expect(() => getDatabase().getCollection(table)).toThrow(message);
    await expect(withTransaction(async (collectionOf) => collectionOf(table))).rejects.toThrow(message);
  });
});

it('reads a transcript although the index on its lines cannot be made', async () => {
  // The first read used to make the index again, swallow the failure, and then
  // read rows whose lists were still text: none validated, so the chat was empty.
  const { sql } = db().prepare(`SELECT sql FROM sqlite_master WHERE name = 'idx_chat_messages_createdAt'`).get() as { sql: string };
  db().exec('DROP INDEX "idx_chat_messages_createdAt"');
  await closeDatabase();
  await initializeDatabase();
  _resetRepositoriesForTesting();
  db().pragma('query_only = ON');
  try {
    expect(await repos().chats.getMessages(chatId)).toEqual([expect.objectContaining({ id: messageId, content: LINE })]);
  } finally {
    db().pragma('query_only = OFF');
    db().exec(sql);
  }
});

/**
 * Four repositories read and write their tables with SQL of their own, and
 * encode by hand. The registry must say the same of each: a row they wrote is
 * read here by the registry's codecs, and must be the row they read back.
 */
describe('the codecs of a table that only raw SQL uses', () => {
  /** A collection reads a NULL as a field that is not there, unless the row's schema refuses that. */
  const asRead = (table: string, row: object) => {
    const { keepsNull } = planOf(rowTable('main', table));
    return Object.fromEntries(Object.entries(row).filter(([column, value]) => value !== null || keepsNull.has(column)));
  };
  const decoded = async (table: string, id: string) =>
    Object.fromEntries(Object.entries(await readRow(table, id)).filter(([, value]) => value !== undefined));

  it('held_mail: every column is plain', async () => {
    const letter: HeldMailRow = {
      id: crypto.randomUUID(), disguiseId: crypto.randomUUID(), disguiseName: 'The Lamplighter', fromName: 'Ottoline',
      fromPostalId: characterId, sentAt: AT, body: '["not", "a list"]', inReplyTo: null, createdAt: AT,
    };
    await repos().heldMail.addHeld(letter);
    expect(await repos().heldMail.readEvery()).toEqual({ rows: [letter], skipped: [] });
    expect(await decoded('held_mail', letter.id)).toEqual(asRead('held_mail', letter));
  });

  it('chat_avatar_timeline: every column is plain', async () => {
    await repos().avatarTimeline.record({
      chatId, characterId, imageId: crypto.randomUUID(), source: 'operator', priorImageId: null,
    });
    const rows = await repos().avatarTimeline.findByChatId(chatId);
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(await decoded('chat_avatar_timeline', row.id)).toEqual(asRead('chat_avatar_timeline', row));
  });

  it('chat_wardrobe_history: slots is JSON and isCurrent a boolean', async () => {
    const entry = (entryIndex: number, isCurrent: boolean): ChatWardrobeHistoryRow => ({
      id: crypto.randomUUID(), chatId, characterId, entryIndex,
      slots: { ...makeEmptyEquippedSlots(), top: [crypto.randomUUID()] }, slotsHash: '0'.repeat(16),
      source: 'operator', actorCharacterId: null, actorToolName: null, isCurrent, createdAt: AT,
    });
    await repos().wardrobeHistory.upsertRows([entry(0, false), entry(1, true)]);
    const rows = await repos().wardrobeHistory.findByChatId(chatId);
    expect(rows.map((row) => [row.isCurrent, row.slots.top.length])).toEqual([[false, 1], [true, 1]]);
    for (const row of rows) expect(await decoded('chat_wardrobe_history', row.id)).toEqual(asRead('chat_wardrobe_history', row));
  });

  it('chat_disguise_timeline: snapshot and knownTo are JSON, a word as well as a list', async () => {
    const entry = (kind: 'on' | 'off', knownTo: ChatDisguiseTimelineRow['knownTo']) => ({
      chatId, participantId: 'seat-1', characterId, effectiveAt: AT, kind,
      disguiseId: null, disguiseName: null, announcement: 'none' as const, knownTo, outfitEntryBefore: null,
      sourceMountPointId: null, sourcePath: null, hostMessageId: null, source: 'operator' as const,
      snapshot: kind === 'off' ? null : {
        disguiseId: crypto.randomUUID(), name: 'The Lamplighter', aliases: ['Wick'], pronouns: null, age: 40,
        identity: null, description: null, physicalDescription: null, physicalPrompts: {}, humanoid: true,
        wearerNotes: null, outfit: [], portraitImageId: null, source: null, takenAt: AT,
      },
    });
    await repos().disguiseTimeline.record(entry('on', ['seat-2']) as never);
    await repos().disguiseTimeline.record(entry('off', 'everyone') as never);
    const rows = await repos().disguiseTimeline.findByChatId(chatId);
    expect(rows.map((row) => [row.knownTo, row.snapshot?.aliases])).toEqual([[['seat-2'], ['Wick']], ['everyone', undefined]]);
    for (const row of rows) expect(await decoded('chat_disguise_timeline', row.id)).toEqual(asRead('chat_disguise_timeline', row));
  });
});
