/**
 * An Inform's rows are stored before its record is posted (refactor 5.1,
 * S3.P2, L055), on a real instance. A trigger makes the database refuse one
 * insert, so what is tested is the real rollback and the real error.
 */

jest.unmock('@/lib/auth/session');

import '../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';
import { startRealInstance, type RealInstance } from '../../helpers/real-instance';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRepositories } from '@/lib/repositories/factory';
import type { ChatInform } from '@/lib/schemas/chat-inform.types';
import { handleCancelInform, handleInform } from '@/server/routes/v1/chats/[id]/actions/inform';

const BODY = 'You notice that the clock has stopped.';

let instance: RealInstance;
let chatId: string;
/** The seats a model plays. The operator has the fourth, without which the chat takes no Inform. */
const seats = [randomUUID(), randomUUID(), randomUUID()];
const operatorSeat = randomUUID();
const repos = () => getRepositories();

beforeAll(async () => { instance = await startRealInstance('inform-not-stored', { template: true }); }, 240_000);
afterAll(async () => { await instance?.stop(); });

beforeEach(async () => {
  const now = new Date().toISOString();
  const characters = await Promise.all(['Orla', 'Tobias', 'Wenna', 'Perrin'].map((name) => repos().characters.create({ name } as never)));
  const chat = await repos().chats.create({
    title: 'The Orangery', contextSummary: null, tags: [],
    participants: characters.map(({ id }, displayOrder) => ({
      id: seats[displayOrder] ?? operatorSeat, type: 'CHARACTER', characterId: id,
      controlledBy: displayOrder < seats.length ? 'llm' : 'user', displayOrder,
      isActive: true, createdAt: now, updatedAt: now,
    })),
  } as never);
  chatId = chat.id;
});
afterEach(() => { jest.restoreAllMocks(); });

const request = (body: unknown) => new Request(`http://localhost/api/v1/chats/${chatId}`, { method: 'POST', body: JSON.stringify(body) });
const context = () => ({ repos: repos() }) as never;
const inform = (body: Record<string, unknown> = {}) =>
  handleInform(request({ contentMarkdown: BODY, targetParticipantIds: null, ...body }), chatId, context());
const cancel = (batchId: string) => handleCancelInform(request({ batchId }), chatId, context());

const rows = () => repos().chatInforms.findByChatId(chatId);
const records = async () =>
  (await repos().chats.getMessages(chatId)).filter((event) => event.type === 'message' && event.systemKind === 'inform');

/** Run `work` while the database refuses an insert into `table` for which `when` holds. */
async function whileInsertsFail<T>(table: string, when: string, work: () => Promise<T>): Promise<T> {
  const db = getRawDatabase()!;
  db.exec(`CREATE TEMP TRIGGER refuse_insert BEFORE INSERT ON main."${table}" WHEN ${when} BEGIN SELECT RAISE(ABORT, 'refused by the test'); END`);
  try {
    return await work();
  } finally {
    db.exec('DROP TRIGGER temp.refuse_insert');
  }
}

/** One row for each seat, one-shot unless asked otherwise, and every row names the one record there is. */
function expectOneWholeBatch(stored: ChatInform[], recordIds: string[]) {
  expect(stored.map((row) => row.participantId).sort()).toEqual([...seats].sort());
  expect(new Set(stored.map((row) => row.batchId)).size).toBe(1);
  expect(stored.map((row) => row.permanent)).toEqual(stored.map(() => false));
  expect(recordIds).toHaveLength(1);
  expect(stored.map((row) => row.recordMessageId)).toEqual(stored.map(() => recordIds[0]));
}

describe('an Inform that the database refuses', () => {
  it('leaves no record and no row when its second row cannot be stored (L055)', async () => {
    await expect(whileInsertsFail('chat_informs', `NEW."participantId" = '${seats[1]}'`, () => inform()))
      .rejects.toThrow('refused by the test');

    expect(await records()).toEqual([]);
    expect(await rows()).toEqual([]);

    // Sent again once the database takes it: one record and one full batch.
    expect((await inform()).status).toBe(201);
    expectOneWholeBatch(await rows(), (await records()).map((record) => record.id));
  });

  it('stands without a record when the record cannot be posted, and names none', async () => {
    const answer = await whileInsertsFail('chat_messages', `NEW."systemKind" = 'inform'`, () => inform({ permanent: true }));

    expect(answer.status).toBe(201);
    const body = await answer.json();
    expect(body.message).toBeNull();
    expect(await records()).toEqual([]);
    const stored = await rows();
    expect(stored).toHaveLength(3);
    expect(stored.every((row) => row.batchId === body.batchId && row.permanent)).toBe(true);
    expect(stored.map((row) => row.recordMessageId ?? null)).toEqual([null, null, null]);

    // It can still be withdrawn.
    expect(await (await cancel(body.batchId)).json()).toEqual({ success: true, removed: 3, recordDeleted: false });
    expect(await rows()).toEqual([]);
  });
});

it('stores the batch before the record, and both name the same message', async () => {
  const atTheRecord: ChatInform[][] = [];
  const chats = repos().chats;
  const addMessage = chats.addMessage.bind(chats);
  jest.spyOn(chats, 'addMessage').mockImplementation(async (...args) => {
    atTheRecord.push(await rows());
    return addMessage(...args);
  });

  const body = await (await inform()).json();

  expect(atTheRecord.map((stored) => stored.length)).toEqual([3]);
  const [record] = await records();
  expect(body.message.id).toBe(record.id);
  expectOneWholeBatch(await rows(), [record.id]);
});

it('an Inform withdrawn from another window before its record is posted leaves no record', async () => {
  const chats = repos().chats;
  const addMessage = chats.addMessage.bind(chats);
  let withdrawal: Promise<Response> | undefined;
  jest.spyOn(chats, 'addMessage').mockImplementation(async (...args) => {
    const [pending] = await repos().chatInforms.findPendingBatches(chatId);
    withdrawal = cancel(pending.batchId);
    // Long enough for a withdrawal that nothing holds back.
    await Promise.race([withdrawal, new Promise((resolve) => setTimeout(resolve, 250))]);
    return addMessage(...args);
  });

  expect((await inform()).status).toBe(201);

  expect(await (await withdrawal!).json()).toEqual({ success: true, removed: 3, recordDeleted: true });
  expect(await rows()).toEqual([]);
  expect(await records()).toEqual([]);
});
