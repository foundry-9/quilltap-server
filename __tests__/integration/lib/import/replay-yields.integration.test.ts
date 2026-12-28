/**
 * A replayed transcript lets the server do other work between its lines
 * (refactor 5.1, S7.P32). A restore, a `.qtap` import, both SillyTavern
 * imports and Continue Elsewhere add old lines one by one, and every wait in
 * that loop is a synchronous SQLite call, so nothing else ran until the last
 * line was in. An import that replaces a chat holds a transaction, and must
 * not yield. A real instance; turns and statements are counted, never time.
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

import fs from 'fs';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { createBackup } from '@/lib/backup/backup-service';
import { restore } from '@/lib/backup/restore/restore';
import { applyChatContinuation } from '@/lib/chat/apply-chat-continuation';
import { countsAsVisibleMessage } from '@/lib/chat/chat-activity';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { ChatsRepository } from '@/lib/database/repositories/chats.repository';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { importLegacyChat, importMultiCharacterChat } from '@/lib/import/sillytavern-import-service';
import type { STMessage } from '@/lib/sillytavern/chat';
import { MESSAGES_PER_TURN } from '@/lib/search-replace/message-plan';

const ROWS = 500;
const YEAR_AGO = Date.now() - 365 * 86_400_000;
const at = (n: number) => new Date(YEAR_AGO + n * 60_000).toISOString();

let instance: RealInstance | undefined;
let profileId: string;
let sourceId: string;
let characterId: string;
let writerId: string;
let bundle: any;
const chats = () => getRepositories().chats;
const line = (n: number, content: string, more: object = {}) =>
  ({ id: crypto.randomUUID(), type: 'message', role: n % 2 ? 'ASSISTANT' : 'USER', content, attachments: [], createdAt: at(n), ...more }) as never;
const seat = () => {
  const now = new Date().toISOString();
  return { id: crypto.randomUUID(), type: 'CHARACTER', characterId, controlledBy: 'llm', connectionProfileId: profileId, status: 'active', isActive: true, displayOrder: 0, hasHistoryAccess: true, createdAt: now, updatedAt: now };
};

/**
 * Watch the replay `run` makes. `gaps` holds how many old lines went in
 * between one turn of the event loop and the next, `turns` how many turns came
 * before the last line, and `reads` what was read from the messages table
 * while the lines went in. On the first of those turns another request posts
 * `POSTED` to the chat being filled.
 */
const POSTED = 'Posted while the old lines go in.';
async function watched(run: () => Promise<unknown>, { post = true } = {}) {
  const addMessage = ChatsRepository.prototype.addMessage;
  let landed = 0;
  let sinceTurn = 0;
  let turns = 0;
  let filling: string | undefined;
  let posted: Promise<unknown> | undefined;
  let watching = true;
  let timerSawRow: number | undefined;
  const gaps: number[] = [];
  const reads: string[] = [];

  const everyTurn = () => {
    if (!watching) return;
    if (landed > 0 && landed < ROWS) {
      turns++;
      gaps.push(sinceTurn);
      sinceTurn = 0;
      if (post && filling && !posted) {
        posted = addMessage.call(chats(), filling, line(0, POSTED, { createdAt: new Date().toISOString() }));
      }
    }
    setImmediate(everyTurn);
  };

  const db = getRawDatabase()!;
  const prepare = db.prepare.bind(db);
  jest.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
    if (landed > 0 && landed < ROWS && /^\s*SELECT[\s\S]*\bchat_messages\b/i.test(sql)) reads.push(sql);
    return prepare(sql);
  }) as never);
  jest.spyOn(ChatsRepository.prototype, 'addMessage').mockImplementation(async function (this: ChatsRepository, chatId, message) {
    const stored = await addMessage.call(this, chatId, message);
    if (!/^Line \d+$/.test((message as { content?: string }).content ?? '')) return stored;
    if (landed === 0) {
      filling = chatId;
      setTimeout(() => { timerSawRow = landed; }, 0);
    }
    landed++;
    sinceTurn++;
    return stored;
  });
  setImmediate(everyTurn);
  try {
    await run();
    await posted;
    await new Promise((resolve) => setTimeout(resolve, 5));
  } finally {
    watching = false;
    jest.restoreAllMocks();
  }
  gaps.push(sinceTurn);
  expect(landed).toBe(ROWS);
  return { turns, longest: Math.max(...gaps), timerSawRow: timerSawRow!, reads, chatId: filling! };
}

const exported = async (id: string): Promise<any> => assembleExportFromStream((async function* () {
  const selection = { type: 'chats', scope: 'selected', selectedIds: [id], includeMemories: false } as any;
  for await (const record of streamExportRecords(selection)) yield JSON.parse(JSON.stringify(record));
})() as any);
const bringIn = async (conflictStrategy: string) => {
  const result = await executeImport(SINGLE_USER_ID, bundle, { conflictStrategy, includeMemories: false, includeRelatedEntities: false } as any);
  expect(result).toMatchObject({ success: true, imported: { chats: 1, messages: ROWS } });
};
const tavern = (): STMessage[] => Array.from({ length: ROWS }, (_, n) =>
  ({ name: n % 2 ? 'Hesper' : 'Tobiah', is_user: n % 2 === 0, is_name: true, send_date: Date.parse(at(n)), mes: `Line ${n}` }) as STMessage);

beforeAll(async () => {
  instance = await startRealInstance('replay-yields');
  profileId = (await getRepositories().connections.create({
    name: 'A Quiet Profile', provider: 'OPENAI', modelName: 'gpt-4o', parameters: {},
  } as never)).id;
  characterId = (await getRepositories().characters.create({ name: 'Hesper' } as never)).id;
  writerId = (await getRepositories().characters.create({ name: 'Tobiah' } as never)).id;
  const source = seat();
  sourceId = (await chats().create({ title: 'The Long Lamp', participants: [source] } as never, { createdAt: at(0) })).id;
  for (let n = 0; n < ROWS; n++) {
    await chats().addMessage(sourceId, line(n, `Line ${n}`, n % 2 ? { participantId: source.id } : {}));
  }
  bundle = await exported(sourceId);
}, 240_000);
afterEach(() => { jest.restoreAllMocks(); });
afterAll(async () => { await instance?.stop(); });

/** Each way in that replays a transcript into a chat that is new here. */
const WAYS_IN: Array<[string, () => Promise<unknown>]> = [
  ['a .qtap import', () => bringIn('duplicate')],
  ['the SillyTavern wizard', () => importMultiCharacterChat(SINGLE_USER_ID, {
    chatData: { messages: tavern() },
    mappings: [
      { speakerName: 'Tobiah', isUser: true, mappingType: 'existing_character', entityId: writerId, controlledBy: 'user' },
      { speakerName: 'Hesper', isUser: false, mappingType: 'existing_character', entityId: characterId, controlledBy: 'llm' },
    ],
    defaultConnectionProfileId: profileId,
  } as never, getRepositories())],
  ['a one-character SillyTavern import', () => importLegacyChat(
    { chatData: { messages: tavern() }, characterId, connectionProfileId: profileId } as never, getRepositories(),
  )],
  ['a restore', async () => {
    // Only the long chat, so that the lines counted are its own.
    for (const chat of await chats().findAll()) if (chat.id !== sourceId) await chats().delete(chat.id);
    const { zipPath } = await createBackup(SINGLE_USER_ID);
    try {
      expect((await restore(zipPath, { mode: 'new-account' })).messages).toBe(ROWS);
    } finally {
      fs.rmSync(zipPath, { force: true });
    }
  }],
  // Last: it posts a line in the source chat, which the ways above count.
  ['Continue Elsewhere', async () => {
    const next = await chats().create({ title: 'The Next Room', participants: [seat()] } as never);
    const result = await applyChatContinuation({ newChatId: next.id, sourceChatId: sourceId, userId: SINGLE_USER_ID, repos: getRepositories() });
    expect(result.replayedMessageCount).toBe(ROWS);
  }],
];

describe.each(WAYS_IN)('%s', (_name, run) => {
  it('gives the event loop a turn, and a line posted in it stands', async () => {
    const { turns, longest, timerSawRow, reads, chatId } = await watched(run);

    expect(turns).toBeGreaterThan(0);
    expect(longest).toBeLessThanOrEqual(MESSAGES_PER_TURN);
    expect(timerSawRow).toBeLessThan(ROWS);

    // Nothing reads the transcript back while it goes in: the rows are counted.
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.filter((sql) => !/^\s*SELECT\s+COUNT\(/i.test(sql))).toEqual([]);

    const rows = await chats().getMessages(chatId);
    expect(rows.filter((row) => (row as { content?: string }).content === POSTED)).toHaveLength(1);
    expect(rows.filter((row) => /^Line \d+$/.test((row as { content?: string }).content ?? ''))).toHaveLength(ROWS);
    expect((await chats().findById(chatId))!.messageCount).toBe(rows.filter(countsAsVisibleMessage).length);
  }, 240_000);
});

it('an import that replaces a chat never yields, because it holds a transaction', async () => {
  const { turns, longest } = await watched(() => bringIn('overwrite'), { post: false });
  expect(turns).toBe(0);
  expect(longest).toBe(ROWS);
  expect(await chats().getMessages(sourceId)).toHaveLength(ROWS);
}, 240_000);
