/**
 * An imported chat keeps the dates of its file, and search can find it
 * (refactor 5.1, S14.P3). The replay of a transcript dates a chat to the
 * moment of the import, and queued nothing for conversation search.
 * A real instance.
 */

// --- Mocks (hoisted). The block a real-instance suite copies; see
// __tests__/helpers/real-instance.ts.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));
jest.unmock('@/lib/database/manager');
jest.unmock('@/lib/repositories/factory');
jest.unmock('@/lib/file-storage/character-vault-bridge');
jest.unmock('@/lib/plugins/provider-validation');
jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});
jest.mock('@/lib/database/backends/sqlite/protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/protection'),
  startPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/llm-logs-protection'),
  startLLMLogsPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/mount-index-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/mount-index-protection'),
  startMountIndexPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/instance-lock', () => ({
  acquireInstanceLock: jest.fn(),
  releaseActiveInstanceLock: jest.fn(),
  releaseInstanceLock: jest.fn(),
  startLockHeartbeat: jest.fn(),
  stopLockHeartbeat: jest.fn(),
  registerInstanceLockShutdownHandler: jest.fn(),
  InstanceLockError: class InstanceLockError extends Error {},
}));
// A chat that is imported or restored is queued for search: no real job child runs it.
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { LANE_PRIORITY } from '@/lib/background-jobs/job-lanes';
import { countsAsVisibleMessage } from '@/lib/chat/chat-activity';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { strictRepositoryFailuresActive } from '@/lib/database/repositories/strict-failures';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { importLegacyChat, importMultiCharacterChat } from '@/lib/import/sillytavern-import-service';
import type { STMessage } from '@/lib/sillytavern/chat';

const DAY = 86_400_000;
const YEAR_AGO = Date.now() - 365 * DAY;
const at = (days: number) => new Date(YEAR_AGO + days * DAY).toISOString();
/** Begun, last said, and last changed (a retitling, say) on three different days. */
const DATES = { createdAt: at(-3), lastMessageAt: at(0), updatedAt: at(2) };

let instance: RealInstance | undefined;
let profileId: string;
const repos = () => getRepositories();
const titled = async (title: string) => (await repos().chats.findAll()).filter((chat) => chat.title === title);
const line = (role: string, createdAt: string, more: object = {}) =>
  ({ id: crypto.randomUUID(), type: 'message', role, content: 'The kettle is on.', attachments: [], createdAt, ...more }) as never;

/** A chat of a year ago whose last row, a Staff note, is later than its last line. */
async function oldChat(title: string) {
  const { id } = await repos().chats.create({ title } as never, { createdAt: DATES.createdAt });
  await repos().chats.addMessage(id, line('USER', DATES.createdAt));
  await repos().chats.addMessage(id, line('ASSISTANT', DATES.lastMessageAt));
  await repos().chats.addMessage(id, line('ASSISTANT', at(1), { systemSender: 'host' }));
  await repos().chats.update(id, { lastMessageAt: DATES.lastMessageAt, updatedAt: DATES.updatedAt });
  return id;
}

async function exportOf(id: string): Promise<any> {
  return assembleExportFromStream((async function* () {
    const selection = { type: 'chats', scope: 'selected', selectedIds: [id], includeMemories: false } as any;
    for await (const record of streamExportRecords(selection)) yield JSON.parse(JSON.stringify(record));
  })() as any);
}
const bringIn = (file: unknown, conflictStrategy: string, more: object = {}) =>
  executeImport(SINGLE_USER_ID, file as any, { conflictStrategy, includeMemories: false, includeRelatedEntities: false, ...more } as any);

const renders = (chatId: string) =>
  getRawDatabase()!
    .prepare(`SELECT priority FROM background_jobs WHERE type = 'CONVERSATION_RENDER' AND json_extract(payload, '$.chatId') = ?`)
    .all(chatId) as Array<{ priority: number }>;
/** The next read of a chat's last line fails as the repository's does: it throws only in the strict scope, and answers null outside it. */
const failLastLineRead = () =>
  jest.spyOn(repos().chats, 'getLastPlayedMessageAt').mockImplementationOnce(async () => {
    if (strictRepositoryFailuresActive()) throw new Error('disk I/O error');
    return null;
  });
const forgetRenders = () => getRawDatabase()!.prepare(`DELETE FROM background_jobs WHERE type = 'CONVERSATION_RENDER'`).run();

beforeAll(async () => {
  instance = await startRealInstance('imported-chat-dates');
  profileId = (await repos().connections.create({
    name: 'A Quiet Profile', provider: 'OPENAI', modelName: 'gpt-4o', parameters: {},
  } as never)).id;
}, 240_000);
afterEach(() => { jest.restoreAllMocks(); });
afterAll(async () => { await instance?.stop(); });

/** Export an old chat and import it under `strategy`; `skip` finds it gone. */
async function carried(strategy: string, label: string) {
  const title = `${label} ${strategy}`;
  const id = await oldChat(title);
  const file = await exportOf(id);
  if (strategy === 'skip') await repos().chats.delete(id);
  forgetRenders();
  const result = await bringIn(file, strategy);
  expect(result).toMatchObject({ success: true, warnings: [], imported: { chats: 1 } });
  const [chat] = await titled(strategy === 'duplicate' ? `${title} (imported)` : title);
  return { chat, file, originalId: id };
}

describe('L268: a .qtap chat keeps its dates', () => {
  it.each(['skip', 'overwrite', 'duplicate'])('%s', async (strategy) => {
    const { chat } = await carried(strategy, 'Dated');
    expect(chat).toMatchObject(DATES);

    // Beside a chat of today, it is the older one.
    const { id: today } = await repos().chats.create({ title: 'Today' } as never);
    await repos().chats.addMessage(today, line('USER', new Date().toISOString()));
    const newest = (await repos().chats.findAll())
      .sort((a, b) => (b.lastMessageAt ?? b.createdAt).localeCompare(a.lastMessageAt ?? a.createdAt));
    expect(newest[0].id).toBe(today);
  });

  it('has no last line when no character spoke', async () => {
    const { id } = await repos().chats.create({ title: 'Only the Staff' } as never, { createdAt: DATES.createdAt });
    await repos().chats.addMessage(id, line('ASSISTANT', at(1), { systemSender: 'host' }));
    const file = await exportOf(id);
    // What a chat edited by an older version can carry.
    file.data.chats[0].lastMessageAt = new Date().toISOString();
    await repos().chats.delete(id);
    await bringIn(file, 'skip');
    const [chat] = await titled('Only the Staff');
    expect(chat.createdAt).toBe(DATES.createdAt);
    expect(chat.lastMessageAt ?? null).toBeNull();
  });

  it('dates to the import only what the file does not say, and seeds to now', async () => {
    const id = await oldChat('Half dated');
    const file = await exportOf(id);
    await repos().chats.delete(id);
    delete file.data.chats[0].createdAt;
    file.data.chats[0].updatedAt = 'last spring';
    const before = Date.now();
    await bringIn(file, 'skip');
    const [half] = await titled('Half dated');
    expect(half.lastMessageAt).toBe(DATES.lastMessageAt);
    expect(Date.parse(half.createdAt)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(half.updatedAt)).toBeGreaterThanOrEqual(before);

    await repos().chats.delete(half.id);
    await bringIn(file, 'skip', { dates: 'now' });
    const [seeded] = await titled('Half dated');
    for (const date of [seeded.createdAt, seeded.updatedAt, seeded.lastMessageAt!]) {
      expect(Date.parse(date)).toBeGreaterThanOrEqual(before);
    }
  });

  it('says so when the last line cannot be read, and never takes that for no line', async () => {
    const id = await oldChat('Unread');
    const file = await exportOf(id);
    await repos().chats.delete(id);
    failLastLineRead();
    const result = await bringIn(file, 'skip');
    expect(result.imported.chats).toBe(1);
    expect(result.warnings.filter((warning) => warning.includes('Unread'))).toHaveLength(1);
    const [chat] = await titled('Unread');
    expect(chat.lastMessageAt).toBeTruthy();
  });
});

const said = (name: string, mes: string, send_date: string, more: Partial<STMessage> = {}): STMessage =>
  ({ name, is_user: name === 'Tobiah', is_name: true, send_date: Date.parse(send_date), mes, ...more }) as STMessage;
const conversation = (): STMessage[] => [
  said('Tobiah', 'Is the lamp lit?', at(-3)),
  said('Hesper', 'Since four.', at(0), {
    swipes: ['Since three.', 'Since four.'], swipe_id: 1,
    swipe_info: [at(-1), at(0)].map((date) => ({ send_date: Date.parse(date), gen_started: 0, gen_finished: 0 })),
  }),
];
const makeCharacter = async (name: string) => (await repos().characters.create({ name } as never)).id;

/** Both SillyTavern ways in. */
const SILLYTAVERN: Array<[string, (messages: STMessage[]) => Promise<any>]> = [
  ['the wizard', async (messages) => (await importMultiCharacterChat(SINGLE_USER_ID, {
    chatData: { messages },
    mappings: [
      { speakerName: 'Tobiah', isUser: true, mappingType: 'existing_character', entityId: await makeCharacter('Tobiah'), controlledBy: 'user' },
      { speakerName: 'Hesper', isUser: false, mappingType: 'existing_character', entityId: await makeCharacter('Hesper'), controlledBy: 'llm' },
    ],
    defaultConnectionProfileId: profileId,
  }, repos())).chat],
  ['one character', async (messages) => (await importLegacyChat(
    { chatData: { messages }, characterId: await makeCharacter('Hesper'), connectionProfileId: profileId }, repos(),
  )).chat],
];

describe.each(SILLYTAVERN)('a SillyTavern chat (%s)', (_way, importChat) => {
  it('L268: is dated by its last line', async () => {
    const answered = await importChat(conversation());
    const chat = (await repos().chats.findById(answered.id))!;
    expect(chat).toMatchObject({ createdAt: at(-3), lastMessageAt: at(0), updatedAt: at(0) });
    expect(answered).toMatchObject({ createdAt: chat.createdAt, updatedAt: chat.updatedAt });
  });

  it('counts its lines as any chat does: a version of a reply is one row, counted once', async () => {
    const { id } = await importChat(conversation());
    const rows = await repos().chats.getMessages(id);
    expect(rows).toHaveLength(3);
    expect((await repos().chats.findById(id))!.messageCount).toBe(rows.filter(countsAsVisibleMessage).length);
  });

  it('is imported though its dates cannot be read back, and with no line at all', async () => {
    failLastLineRead();
    const unread = (await repos().chats.findById((await importChat(conversation())).id))!;
    expect(unread.lastMessageAt).toBeTruthy();

    const empty = (await repos().chats.findById((await importChat([])).id))!;
    expect(empty.lastMessageAt ?? null).toBeNull();
    expect(empty.messageCount).toBe(0);
  });

  it('L280: queues one render, behind live work', async () => {
    const { id } = await importChat(conversation());
    expect(renders(id)).toEqual([{ priority: LANE_PRIORITY.backfill }]);
  });
});

describe('L280: a .qtap chat is queued for conversation search', () => {
  it.each(['skip', 'overwrite', 'duplicate'])('once, behind live work (%s)', async (strategy) => {
    const { chat, originalId } = await carried(strategy, 'Searchable');
    expect(renders(chat.id)).toEqual([{ priority: LANE_PRIORITY.backfill }]);
    if (strategy === 'duplicate') expect(renders(originalId)).toEqual([]);
  });

  it('but not a chat that was skipped', async () => {
    const id = await oldChat('Already here');
    const file = await exportOf(id);
    forgetRenders();
    const result = await bringIn(file, 'skip');
    expect(result.skipped.chats).toBe(1);
    expect(renders(id)).toEqual([]);
  });

  it('and is imported when the queue refuses it', async () => {
    const id = await oldChat('Not queued');
    const file = await exportOf(id);
    await repos().chats.delete(id);
    jest.spyOn(repos().backgroundJobs, 'create').mockRejectedValueOnce(new Error('database is locked'));
    expect(await bringIn(file, 'skip')).toMatchObject({ success: true, imported: { chats: 1 } });
    const [chat] = await titled('Not queued');
    expect(renders(chat.id)).toEqual([]);
  });

  it('also when a later step stops the import', async () => {
    const id = await oldChat('Stopped after');
    const file = await exportOf(id);
    await repos().chats.delete(id);
    // A list that cannot be walked stops the import after the chats are in.
    file.data.promptTemplates = { length: 1 };
    const result = await bringIn(file, 'skip');
    expect(result.success).toBe(false);
    const [chat] = await titled('Stopped after');
    expect(renders(chat.id)).toHaveLength(1);
  });
});
