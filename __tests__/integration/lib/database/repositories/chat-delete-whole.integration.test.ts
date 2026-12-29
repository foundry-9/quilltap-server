/**
 * A chat delete is one transaction (S11.P2). The chat's row, its messages, its
 * annotations, its open-document rows and its waiting jobs go together or not
 * at all, and what cannot be rolled back (its shells, a console conversation's
 * attachments) goes only once the rows have.
 *
 * Refusals are made with a trigger, so the delete fails as SQLite fails it.
 */

const disposeChatSessions = jest.fn();
jest.mock('@/lib/terminal/pty-manager', () => ({
  ptyManager: { disposeChatSessions: (...args: unknown[]) => disposeChatSessions(...args) },
}));

const discardOrder: string[] = [];
jest.mock('@/lib/console-engine/attachments', () => {
  const actual = jest.requireActual('@/lib/console-engine/attachments');
  return {
    ...actual,
    deleteConsoleAttachments: jest.fn(async (_folder: string, _repos: unknown, _chatId: string, ids: string[]) => {
      discardOrder.push(...ids);
      return { deleted: ids.length, kept: 0 };
    }),
  };
});

const mockPublishRealtime = jest.fn();
jest.mock('@/lib/realtime/bus', () => ({
  ...jest.requireActual('@/lib/realtime/bus'),
  publishRealtime: (...args: unknown[]) => mockPublishRealtime(...args),
}));

import '../../../../helpers/real-instance-mocks';
import { startRealInstance, type RealInstance } from '../../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { executeCascadeDelete } from '@/lib/cascade-delete';
import type { BackgroundJobStatus, BackgroundJobType } from '@/lib/schemas/types';

let instance: RealInstance;
const repos = () => getRepositories();
const db = () => getRawDatabase()!;
const AT = '2026-05-04T10:00:00.000Z';

const rowsIn = (table: string, chatId: string) =>
  db().prepare(`SELECT * FROM "${table}" WHERE "chatId" = ? ORDER BY "id"`).all(chatId) as any[];
const jobsOf = (chatId: string) =>
  (db().prepare('SELECT * FROM "background_jobs" ORDER BY "id"').all() as any[]).filter((row) => String(row.payload).includes(chatId));
const statusesOf = (chatId: string) => jobsOf(chatId).map((row) => row.status).sort();
/** Everything the delete takes, as stored. */
const stored = (chatId: string) => ({
  chat: db().prepare('SELECT * FROM "chats" WHERE "id" = ?').get(chatId),
  messages: rowsIn('chat_messages', chatId),
  annotations: rowsIn('conversation_annotations', chatId),
  documents: rowsIn('chat_documents', chatId),
  jobs: jobsOf(chatId),
});

const queue = async (chatId: string, type: BackgroundJobType, status: BackgroundJobStatus, extra: Record<string, unknown> = {}) =>
  (await repos().backgroundJobs.create({
    type, status, payload: { chatId, ...extra }, priority: 200, attempts: 0, maxAttempts: 3, scheduledAt: AT,
  } as any)).id;

/** A chat with a line, a note on it, an open document, a waiting title job and a held portrait. */
async function furnishedChat(title: string, row: Record<string, unknown> = {}, attachments: string[] = []) {
  const chat = await repos().chats.create({ title, ...row } as any);
  await repos().chats.addMessage(chat.id, {
    id: crypto.randomUUID(), type: 'message', role: 'USER', content: 'Wind the orrery.', attachments, createdAt: AT,
  } as any);
  await repos().conversationAnnotations.create({
    chatId: chat.id, messageIndex: 0, characterName: 'Philomena', content: 'A fine beginning.', createdAt: AT, updatedAt: AT,
  } as any);
  await repos().chatDocuments.create({ chatId: chat.id, filePath: 'notes.md', scope: 'project' } as any);
  await queue(chat.id, 'TITLE_UPDATE', 'PENDING', { connectionProfileId: crypto.randomUUID(), currentInterchange: 2 });
  await queue(chat.id, 'CHARACTER_AVATAR_GENERATION', 'HELD', { characterId: crypto.randomUUID(), awaitingTurn: true });
  return chat;
}

/** Runs `work` while `table` refuses to give up a row. */
async function refusing<T>(table: string, work: () => Promise<T>): Promise<T> {
  db().exec(`CREATE TEMP TRIGGER refuse_delete BEFORE DELETE ON main."${table}" BEGIN SELECT RAISE(ABORT, 'refused'); END`);
  try {
    return await work();
  } finally {
    db().exec('DROP TRIGGER refuse_delete');
  }
}

beforeAll(async () => { instance = await startRealInstance('chat-delete-whole'); }, 240_000);
beforeEach(() => { discardOrder.length = 0; disposeChatSessions.mockClear(); mockPublishRealtime.mockClear(); });
afterEach(() => { jest.restoreAllMocks(); });
afterAll(async () => { await instance?.stop(); });

describe('all or nothing (L200)', () => {
  it.each([
    ['messages', 'chat_messages'],
    ['annotations', 'conversation_annotations'],
    ['open documents', 'chat_documents'],
    ['waiting jobs', 'background_jobs'],
    ['row', 'chats'],
  ])('fails, and leaves the chat whole, when its %s cannot be deleted', async (_what, table) => {
    const chat = await furnishedChat(`The Brass Orrery (${table})`, { chatType: 'brahma' }, [crypto.randomUUID()]);
    const before = stored(chat.id);
    mockPublishRealtime.mockClear();

    await refusing(table, () => expect(repos().chats.delete(chat.id)).rejects.toThrow('refused'));

    expect(stored(chat.id)).toEqual(before);
    expect(db().inTransaction).toBe(false);
    expect(disposeChatSessions).not.toHaveBeenCalled();
    expect(discardOrder).toEqual([]);
    expect(mockPublishRealtime).not.toHaveBeenCalled();

    // Nothing stands in the way of a second try.
    await expect(repos().chats.delete(chat.id)).resolves.toBe(true);
    expect(stored(chat.id)).toEqual({ chat: undefined, messages: [], annotations: [], documents: [], jobs: [] });
  });

  it('leaves no message, annotation or open-document row, and touches no other chat', async () => {
    const chat = await furnishedChat('The Clockwork Tea');
    const other = await furnishedChat('The Copper Swan');
    const before = stored(other.id);

    await expect(repos().chats.delete(chat.id)).resolves.toBe(true);

    expect(stored(chat.id)).toEqual({ chat: undefined, messages: [], annotations: [], documents: [], jobs: [] });
    expect(stored(other.id)).toEqual(before);
    expect(disposeChatSessions).toHaveBeenCalledWith(chat.id);
  });

  it('deletes an empty chat, and answers false for one that is not there', async () => {
    const chat = await repos().chats.create({ title: 'The Silent Gramophone' } as any);
    await expect(repos().chats.delete(chat.id)).resolves.toBe(true);
    await expect(repos().chats.delete(chat.id)).resolves.toBe(false);
  });

  it('deletes a chat whose row does not validate', async () => {
    const chat = await furnishedChat('The Paper Zeppelin');
    db().prepare('UPDATE "chats" SET "participants" = ? WHERE "id" = ?').run('{torn', chat.id);
    await expect(repos().chats.delete(chat.id)).resolves.toBe(true);
    expect(stored(chat.id)).toEqual({ chat: undefined, messages: [], annotations: [], documents: [], jobs: [] });
  });

  it('discards a console conversation\'s attachments once the rows are gone', async () => {
    const file = crypto.randomUUID();
    const chat = await furnishedChat('The Glass Tramway', { chatType: 'calliope' }, [file]);
    await expect(repos().chats.delete(chat.id)).resolves.toBe(true);
    expect(discardOrder).toEqual([file]);
  });
});

describe('the waiting jobs of a deleted chat (L211)', () => {
  it('go with it, and another chat\'s do not', async () => {
    const chat = await furnishedChat('The Amber Planetarium');
    const other = await furnishedChat('The Walnut Telegraph');
    await queue(chat.id, 'CONTEXT_SUMMARY', 'FAILED');
    await queue(chat.id, 'STORY_BACKGROUND_GENERATION', 'PAUSED');
    mockPublishRealtime.mockClear();

    await repos().chats.delete(chat.id);

    expect(statusesOf(chat.id)).toEqual([]);
    expect(statusesOf(other.id)).toEqual(['HELD', 'PENDING']);
    expect(mockPublishRealtime).toHaveBeenCalledWith('jobs');
  });

  it('leaves a running job, a finished one, and one that names no chat or has a damaged payload', async () => {
    const chat = await repos().chats.create({ title: 'The Lamplit Ledger' } as any);
    await queue(chat.id, 'TITLE_UPDATE', 'PROCESSING');
    await queue(chat.id, 'TITLE_UPDATE', 'COMPLETED');
    await queue(chat.id, 'TITLE_UPDATE', 'DEAD');
    const damaged = await queue(chat.id, 'TITLE_UPDATE', 'PENDING');
    db().prepare('UPDATE "background_jobs" SET "payload" = ? WHERE "id" = ?').run(`{"chatId":"${chat.id}"`, damaged);
    const sweep = await repos().backgroundJobs.create({
      type: 'HISTORY_SWEEP', status: 'PENDING', payload: { historyId: crypto.randomUUID() }, priority: 200, attempts: 0, maxAttempts: 3, scheduledAt: AT,
    } as any);

    await expect(repos().chats.delete(chat.id)).resolves.toBe(true);

    expect(statusesOf(chat.id)).toEqual(['COMPLETED', 'DEAD', 'PENDING', 'PROCESSING']);
    expect(await repos().backgroundJobs.findById(sweep.id)).toMatchObject({ status: 'PENDING' });
  });

  it('go when the chat goes with its character', async () => {
    const character = await repos().characters.create({ name: 'Philomena' } as any);
    const chat = await furnishedChat('The Ivory Semaphore', {
      participants: [{
        id: crypto.randomUUID(), type: 'CHARACTER', characterId: character.id, controlledBy: 'llm', displayOrder: 0, isActive: true, createdAt: AT, updatedAt: AT,
      }],
    });

    const result = await executeCascadeDelete(character.id, { deleteExclusiveChats: true, deleteExclusiveImages: false });

    expect(result).toMatchObject({ success: true, deletedChats: 1 });
    expect(jobsOf(chat.id)).toEqual([]);
  });

  it('go when an import replaces the chat, and stay when that import is refused', async () => {
    const chat = await furnishedChat('The Quicksilver Post');
    const selection = { type: 'chats', scope: 'selected', selectedIds: [chat.id], includeMemories: false } as any;
    const file = await assembleExportFromStream((async function* () {
      for await (const record of streamExportRecords(selection)) yield JSON.parse(JSON.stringify(record));
    })() as any) as any;
    const options = { conflictStrategy: 'overwrite', includeMemories: false, includeRelatedEntities: false } as any;
    const before = stored(chat.id);

    const spy = jest.spyOn(repos().chats, 'create').mockRejectedValue(new Error('database or disk is full'));
    const refused = await executeImport(SINGLE_USER_ID, file, options);
    expect(refused.imported.chats).toBe(0);
    expect(stored(chat.id)).toEqual(before);
    spy.mockRestore();

    const replaced = await executeImport(SINGLE_USER_ID, file, options);
    expect(replaced.imported.chats).toBe(1);
    expect(jobsOf(chat.id).filter((row) => before.jobs.some((old) => old.id === row.id))).toEqual([]);
  });
});
