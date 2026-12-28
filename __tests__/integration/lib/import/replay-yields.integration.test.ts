/**
 * A replayed transcript lets the server do other work between its lines
 * (refactor 5.1, S7.P32). A restore, a `.qtap` import, both SillyTavern
 * imports and Continue Elsewhere put a whole transcript in, and every wait in
 * that is a synchronous SQLite call, so nothing else ran until the last line
 * was in. A restore and a `.qtap` import go through the replay door, by batches
 * (S7.P11); the others still add line by line. An import that replaces a chat
 * holds a transaction, and must not yield. A real instance; turns and
 * statements are counted, never time.
 */

jest.unmock('@/lib/file-storage/character-vault-bridge');
// A chat that is imported or restored is queued for search: no real job child runs it.
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));

import fs from 'fs';

import '../../../helpers/real-instance-mocks';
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
import { ROWS_PER_TRANSCRIPT_BATCH } from '@/lib/database/repositories/chats-transcript.ops';
import { MESSAGES_PER_TURN } from '@/lib/search-replace/message-plan';

/** More than one batch of the replay door. */
const ROWS = 600;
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
 * Watch the replay `run` makes, from the table itself. `longest` is the most
 * old lines that went in between one turn of the event loop and the next,
 * `turns` how many turns came with some lines in and some not, and `reads` what
 * was read from the messages table while the lines went in. On the first of
 * those turns another request posts `POSTED` to the chat being filled.
 */
const POSTED = 'Posted while the old lines go in.';
async function watched(run: () => Promise<unknown>, { replacing }: { replacing?: string } = {}) {
  const db = getRawDatabase()!;
  const prepare = db.prepare.bind(db);
  // The old lines of the chat being filled: the replaced one, or one that was not here before.
  const others = JSON.stringify((await chats().findAll()).map((chat) => chat.id).filter((id) => id !== replacing));
  const oldLines = prepare(
    `SELECT COUNT(*) AS n, MAX(chatId) AS chatId FROM chat_messages
      WHERE chatId NOT IN (SELECT value FROM json_each(?)) AND qt_text(content) LIKE 'Line %'`,
  );
  const now = () => oldLines.get(others) as { n: number; chatId: string };
  let seen = now().n;
  let turns = 0;
  let longest = 0;
  let filling: string | undefined;
  let posted: Promise<unknown> | undefined;
  let watching = true;
  const reads: string[] = [];

  const look = () => {
    const { n: landed, chatId } = now();
    longest = Math.max(longest, landed - seen);
    seen = landed;
    // For a replaced chat, a turn with no line in it is one too many as well.
    if (landed < ROWS && (landed > 0 || replacing)) {
      turns++;
      filling ??= chatId;
      if (!replacing) posted ??= chats().addMessage(filling, line(0, POSTED, { createdAt: new Date().toISOString() }));
    }
  };
  const everyTurn = () => {
    if (!watching) return;
    look();
    setImmediate(everyTurn);
  };
  jest.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
    if (/^\s*SELECT[\s\S]*\bchat_messages\b/i.test(sql)) {
      const { n } = now();
      if (n > 0 && n < ROWS) reads.push(sql);
    }
    return prepare(sql);
  }) as never);
  setImmediate(everyTurn);
  try {
    await run();
    await posted;
  } finally {
    watching = false;
    jest.restoreAllMocks();
  }
  look();
  return { turns, longest, reads, chatId: filling! };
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

/** Each way in that replays a transcript into a chat that is new here, and how many lines it may put in at one go. */
const WAYS_IN: Array<[string, number, () => Promise<unknown>]> = [
  ['a .qtap import', ROWS_PER_TRANSCRIPT_BATCH, () => bringIn('duplicate')],
  ['the SillyTavern wizard', MESSAGES_PER_TURN, () => importMultiCharacterChat(SINGLE_USER_ID, {
    chatData: { messages: tavern() },
    mappings: [
      { speakerName: 'Tobiah', isUser: true, mappingType: 'existing_character', entityId: writerId, controlledBy: 'user' },
      { speakerName: 'Hesper', isUser: false, mappingType: 'existing_character', entityId: characterId, controlledBy: 'llm' },
    ],
    defaultConnectionProfileId: profileId,
  } as never, getRepositories())],
  ['a one-character SillyTavern import', MESSAGES_PER_TURN, () => importLegacyChat(
    { chatData: { messages: tavern() }, characterId, connectionProfileId: profileId } as never, getRepositories(),
  )],
  ['a restore', ROWS_PER_TRANSCRIPT_BATCH, async () => {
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
  ['Continue Elsewhere', MESSAGES_PER_TURN, async () => {
    const next = await chats().create({ title: 'The Next Room', participants: [seat()] } as never);
    const result = await applyChatContinuation({ newChatId: next.id, sourceChatId: sourceId, userId: SINGLE_USER_ID, repos: getRepositories() });
    expect(result.replayedMessageCount).toBe(ROWS);
  }],
];

describe.each(WAYS_IN)('%s', (_name, atOneGo, run) => {
  it('gives the event loop a turn, and a line posted in it stands', async () => {
    const { turns, longest, reads, chatId } = await watched(run);

    expect(turns).toBeGreaterThan(0);
    expect(longest).toBeLessThanOrEqual(atOneGo);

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
  const { turns } = await watched(() => bringIn('overwrite'), { replacing: sourceId });
  expect(turns).toBe(0);
  expect((await chats().getMessages(sourceId)).filter((row) => /^Line \d+$/.test((row as { content?: string }).content ?? ''))).toHaveLength(ROWS);
}, 240_000);
