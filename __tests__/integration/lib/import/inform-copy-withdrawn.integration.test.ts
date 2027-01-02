/**
 * A pending Inform can be withdrawn in a chat and in its copy (refactor 5.1,
 * S14.P10, L278), on a real instance. A Duplicate import used to give the copy
 * the original's batch id, and the withdrawal, which looked the batch up by
 * that id alone, then refused in both chats.
 */

// A chat that is imported is queued for search: no real job child runs it.
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
jest.unmock('@/lib/auth/session');

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { handleCancelInform, handleInform } from '@/server/routes/v1/chats/[id]/actions/inform';

const repos = () => getRepositories();
/** The seats a model plays; the operator has the third. */
const seats = [randomUUID(), randomUUID()];

let instance: RealInstance;
let originalId: string;
let batchId: string;

beforeAll(async () => { instance = await startRealInstance('inform-copy-withdrawn', { template: true }); }, 240_000);
afterAll(async () => { await instance?.stop(); });

beforeEach(async () => {
  const now = new Date().toISOString();
  const characters = await Promise.all(['Orla', 'Tobias', 'Perrin'].map((name) => repos().characters.create({ name } as never)));
  const chat = await repos().chats.create({
    title: 'The Orangery', contextSummary: null, tags: [],
    participants: characters.map(({ id }, displayOrder) => ({
      id: seats[displayOrder] ?? randomUUID(), type: 'CHARACTER', characterId: id,
      controlledBy: displayOrder < seats.length ? 'llm' : 'user', displayOrder,
      isActive: true, createdAt: now, updatedAt: now,
    })),
  } as never);
  originalId = chat.id;
  const posted = await handleInform(
    request(originalId, { contentMarkdown: 'The clock has stopped.', targetParticipantIds: null }), originalId, context());
  expect(posted.status).toBe(201);
  batchId = (await posted.json()).batchId;
});

const request = (chatId: string, body: unknown) =>
  new Request(`http://localhost/api/v1/chats/${chatId}`, { method: 'POST', body: JSON.stringify(body) });
const context = () => ({ repos: repos() }) as never;
async function cancel(chatId: string, batch: string) {
  const answer = await handleCancelInform(request(chatId, { batchId: batch }), chatId, context());
  return { status: answer.status, body: await answer.json() };
}

const rowsOf = (chatId: string) => repos().chatInforms.findByChatId(chatId);
const batchesOf = async (chatId: string) => [...new Set((await rowsOf(chatId)).map((row) => row.batchId))];
const recordsOf = async (chatId: string) =>
  (await repos().chats.getMessages(chatId)).filter((event) => event.type === 'message' && event.systemKind === 'inform');

/** Export the original and import the file again; answers the chat that came of it. */
async function importAgain(conflictStrategy: 'duplicate' | 'overwrite'): Promise<string> {
  const selection = { type: 'chats', scope: 'selected', selectedIds: [originalId], includeMemories: false };
  const file = await assembleExportFromStream((async function* () {
    for await (const record of streamExportRecords(selection as never)) yield JSON.parse(JSON.stringify(record));
  })() as never);
  const before = new Set((await repos().chats.findAll()).map((chat) => chat.id));
  const result = await executeImport(SINGLE_USER_ID, file as never, {
    conflictStrategy, includeMemories: false, includeRelatedEntities: false,
  });
  expect(result).toMatchObject({ success: true, warnings: [], imported: { chats: 1, chatInforms: 2 } });
  const made = (await repos().chats.findAll()).filter((chat) => !before.has(chat.id));
  return conflictStrategy === 'duplicate' ? made[0].id : originalId;
}

const WITHDRAWN = { status: 200, body: { success: true, removed: 2, recordDeleted: true } };

it('a duplicated chat and its original each withdraw their own Inform', async () => {
  const copyId = await importAgain('duplicate');

  const copied = await batchesOf(copyId);
  expect(copied).toHaveLength(1);
  expect(await cancel(copyId, copied[0])).toEqual(WITHDRAWN);
  expect(await rowsOf(copyId)).toEqual([]);
  expect(await recordsOf(copyId)).toEqual([]);

  expect(await rowsOf(originalId)).toHaveLength(2);
  expect(await recordsOf(originalId)).toHaveLength(1);
  expect(await cancel(originalId, batchId)).toEqual(WITHDRAWN);
  expect(await rowsOf(originalId)).toEqual([]);

  // Last, so that the withdrawals above are seen first: the copy has a batch of its own.
  expect(copied[0]).not.toBe(batchId);
});

it('a pair that an earlier import left with one batch id can be withdrawn too, each by itself', async () => {
  const copyId = await importAgain('duplicate');
  getRawDatabase()!.prepare('UPDATE chat_informs SET batchId = ? WHERE chatId = ?').run(batchId, copyId);

  expect(await cancel(originalId, batchId)).toEqual(WITHDRAWN);
  expect(await rowsOf(originalId)).toEqual([]);
  expect(await rowsOf(copyId)).toHaveLength(2);
  expect(await recordsOf(copyId)).toHaveLength(1);

  expect(await cancel(copyId, batchId)).toEqual(WITHDRAWN);
  expect(await rowsOf(copyId)).toEqual([]);
});

it('a chat that is overwritten keeps its batch id, and the Inform can be withdrawn', async () => {
  await importAgain('overwrite');

  expect(await batchesOf(originalId)).toEqual([batchId]);
  expect(await cancel(originalId, batchId)).toEqual(WITHDRAWN);
});

it('a record that could not be posted is taken off the rows of its own chat alone', async () => {
  const copyId = await importAgain('duplicate');
  getRawDatabase()!.prepare('UPDATE chat_informs SET batchId = ? WHERE chatId = ?').run(batchId, copyId);

  expect(await repos().chatInforms.clearRecordMessage(originalId, batchId)).toBe(2);

  expect((await rowsOf(originalId)).map((row) => row.recordMessageId ?? null)).toEqual([null, null]);
  const [record] = await recordsOf(copyId);
  expect((await rowsOf(copyId)).map((row) => row.recordMessageId)).toEqual([record.id, record.id]);
});
