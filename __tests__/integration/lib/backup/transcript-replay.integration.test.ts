/**
 * The replay door (refactor 5.1, S7.P11): an old transcript goes into a chat
 * by batches, and the chat's row is written once from the lines that are in.
 * It must leave what the old loop over `chats.addMessage` left, and hold when a
 * row is at fault, a batch fails, or the chat changes while the lines go in.
 * A real instance.
 */

// A chat that is imported or restored is queued for search: no real job child runs it.
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
const published: string[] = [];
jest.mock('@/lib/realtime/bus', () => {
  const actual = jest.requireActual('@/lib/realtime/bus');
  return { ...actual, publishRealtime: (topic: string, id?: string) => { published.push(`${topic}:${id ?? ''}`); actual.publishRealtime(topic, id); } };
});

import fs from 'fs';

import '../../../helpers/real-instance-mocks';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { sqliteError } from '../../../helpers/sqlite-fault';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { createBackup } from '@/lib/backup/backup-service';
import { archivedRotationOf } from '@/lib/backup/chat-rotation';
import { restore } from '@/lib/backup/restore/restore';
import { applyChatContinuation } from '@/lib/chat/apply-chat-continuation';
import { EMPTY_DISGUISE_LEDGER } from '@/lib/disguises/ledger';
import { replayTranscript, replayWhatLands, type ReplayOptions } from '@/lib/chat/lines/replay-transcript';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { RepositoryReadError } from '@/lib/database/repository-errors';
import { ROWS_PER_TRANSCRIPT_BATCH } from '@/lib/database/repositories/chats-transcript.ops';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { importLegacyChat, importMultiCharacterChat } from '@/lib/import/sillytavern-import-service';
import type { ChatEvent, ChatMetadata } from '@/lib/schemas/types';

const DAY = 86_400_000;
const YEAR_AGO = Date.now() - 365 * DAY;
const at = (days: number, more = 0) => new Date(YEAR_AGO + days * DAY + more).toISOString();
const STRANGER = '99999999-9999-4999-8999-999999999999';

let instance: RealInstance | undefined;
const chats = () => getRepositories().chats;
const db = () => getRawDatabase()!;
const rowsOf = (chatId: string) =>
  db().prepare('SELECT * FROM chat_messages WHERE chatId = ? ORDER BY createdAt, id').all(chatId) as Array<Record<string, unknown>>;
const rowOf = (chatId: string) => db().prepare('SELECT * FROM chats WHERE id = ?').get(chatId) as Record<string, unknown>;
const line = (n: number, more: object = {}) => ({
  id: crypto.randomUUID(), type: 'message', role: n % 2 ? 'ASSISTANT' : 'USER', content: `Line ${n}`, attachments: [], createdAt: at(0, n * 1000), ...more,
}) as never as ChatEvent;
const lines = (count: number) => Array.from({ length: count }, (_, n) => line(n));
const seat = (displayOrder: number) => {
  const id = crypto.randomUUID();
  return { id, type: 'CHARACTER', characterId: crypto.randomUUID(), controlledBy: 'llm', status: 'active', isActive: true, displayOrder, createdAt: at(-1), updatedAt: at(-1) };
};
const emptyChat = async (title: string, more: object = {}) => (await chats().create({ title, ...more } as never, { createdAt: at(-1) })).id;
const ARCHIVE: ReplayOptions = { dates: { kind: 'archive', updatedAt: at(3) }, rotation: null };
const exportOf = async (id: string): Promise<any> => assembleExportFromStream((async function* () {
  const selection = { type: 'chats', scope: 'selected', selectedIds: [id], includeMemories: false } as any;
  for await (const record of streamExportRecords(selection)) yield JSON.parse(JSON.stringify(record));
})() as any);
const bringIn = (file: unknown, conflictStrategy: string) => executeImport(
  SINGLE_USER_ID, file as any, { conflictStrategy, includeMemories: false, includeRelatedEntities: false } as any,
);

/** Fail the `nth` insert of a message with the driver's error; answers how many were asked for. */
function failInsert(nth: number, code: Parameters<typeof sqliteError>[0] = 'SQLITE_IOERR_WRITE') {
  const real = db();
  const prepare = real.prepare.bind(real);
  const count = { asked: 0 };
  jest.spyOn(real, 'prepare').mockImplementation(((sql: string) => {
    if (/^\s*INSERT INTO "chat_messages"/.test(sql) && ++count.asked === nth) throw sqliteError(code);
    return prepare(sql);
  }) as never);
  return count;
}
/** Run `act` on the first turn of the event loop after some lines, but not all, are in. */
function whileFilling(chatId: string, total: number, act: () => Promise<unknown>) {
  const landed = db().prepare('SELECT COUNT(*) AS n FROM chat_messages WHERE chatId = ?');
  let done: Promise<unknown> | undefined;
  let stopped = false;
  const look = () => {
    if (stopped || done) return;
    const { n } = landed.get(chatId) as { n: number };
    if (n > 0 && n < total) done = act();
    else setImmediate(look);
  };
  setImmediate(look);
  return async () => { stopped = true; expect(done).toBeDefined(); await done; };
}

beforeAll(async () => { instance = await startRealInstance('transcript-replay'); }, 240_000);
afterEach(() => { jest.restoreAllMocks(); });
afterAll(async () => { await instance?.stop(); });

/** What a chat holds that a replay can get wrong: events, versions of a reply, whispers, Staff rows, a queue that ran empty. */
async function mixedChat(title: string): Promise<ChatMetadata> {
  const [a, b, c] = [seat(0), seat(1), seat(2)];
  const { id } = await chats().create({ title, participants: [a, b, c] } as never, { createdAt: at(-1) });
  const swipe = `swipe-${crypto.randomUUID()}`;
  const rows = [
    line(0, { participantId: a.id }),
    line(1, { participantId: b.id, swipeGroupId: swipe, swipeIndex: 0, reasoningContent: 'Let me think.', provider: 'TEST', modelName: 'small', tokenCount: 7 }),
    line(3, { participantId: b.id, swipeGroupId: swipe, swipeIndex: 1, dangerFlags: [] }),
    line(5, { participantId: c.id, targetParticipantIds: [a.id], content: 'A whisper. '.repeat(400) }),
    line(6, { role: 'TOOL', content: '{"tool":"rng"}' }),
    line(8, { role: 'SYSTEM' }),
    { id: crypto.randomUUID(), type: 'system', systemEventType: 'TITLE_GENERATION', description: 'Titled', totalTokens: 12, createdAt: at(1) } as never as ChatEvent,
    line(9, { systemSender: 'host', systemKind: 'timestamp', opaqueContent: 'The time.', hostEvent: { participantId: a.id, toStatus: 'active' }, createdAt: at(2) }),
  ];
  for (const row of rows) await chats().addMessage(id, row);
  await chats().update(id, {
    turnQueue: '[]',
    spokenThisCycleParticipantIds: JSON.stringify([b.id]),
    cycleOrderParticipantIds: JSON.stringify([c.id, STRANGER, a.id]),
    lastMessageAt: at(0, 5000),
    updatedAt: at(3),
  });
  return (await chats().findById(id))!;
}

/** The replay as it was before the door: each line through `addMessage`, then the row put right. */
async function theOldWay(chat: ChatMetadata, messages: ChatEvent[]) {
  const { id, createdAt, updatedAt, ...row } = chat;
  await chats().create(row as never, { id, createdAt, updatedAt });
  for (const message of messages) await chats().addMessage(id, message);
  await chats().update(id, { lastMessageAt: await chats().getLastPlayedMessageAt(id), ...archivedRotationOf(chat), updatedAt });
}

/** Both tables, without the version: the two ways count it differently, on purpose. */
const stored = (chatId: string) => {
  const { transcriptVersion: _version, ...chat } = rowOf(chatId);
  return { chat, rows: rowsOf(chatId) };
};

describe('the door leaves what the old loop left', () => {
  async function byTheOldWay(title: string) {
    const chat = await mixedChat(title);
    const messages = await chats().getMessages(chat.id);
    await chats().delete(chat.id);
    await theOldWay(chat, messages);
    const before = stored(chat.id);
    expect(before.rows).toHaveLength(8);
    expect(before.chat).toMatchObject({ messageCount: 5, lastMessageAt: at(0, 5000), updatedAt: at(3), turnQueue: '[]' });
    expect(JSON.parse(before.chat.cycleOrderParticipantIds as string)).toEqual([chat.participants[2].id, chat.participants[0].id]);
    return { id: chat.id, before };
  }

  it('in a Replace restore', async () => {
    const { id, before } = await byTheOldWay('The Whispering Gallery');
    const { zipPath } = await createBackup(SINGLE_USER_ID);
    try {
      const summary = await restore(zipPath, { mode: 'replace' });
      expect(summary.messages).toBe(7);
      expect(summary.warnings.filter((warning) => warning.includes('Whispering'))).toEqual([]);
    } finally {
      fs.rmSync(zipPath, { force: true });
    }
    expect(stored(id)).toEqual(before);
  }, 240_000);

  it('in an overwriting import', async () => {
    const { id, before } = await byTheOldWay('The Echoing Stair');
    expect(await bringIn(await exportOf(id), 'overwrite')).toMatchObject({ warnings: [], imported: { chats: 1, messages: 7 } });
    expect(stored(id)).toEqual(before);
  });
});

describe('a long transcript', () => {
  const LONG = 2 * ROWS_PER_TRANSCRIPT_BATCH + 100;

  it('counts the chat, writes its row and announces the change a fixed number of times', async () => {
    const id = await emptyChat('The Long Gallery');
    const real = db();
    const prepare = real.prepare.bind(real);
    const statements: string[] = [];
    jest.spyOn(real, 'prepare').mockImplementation(((sql: string) => { statements.push(sql); return prepare(sql); }) as never);
    published.length = 0;
    const before = Date.now();

    const report = await replayTranscript(chats(), id, lines(LONG), ARCHIVE);

    expect(report).toMatchObject({ messages: LONG, refused: [] });
    expect(statements.filter((sql) => /SELECT COUNT/i.test(sql))).toHaveLength(1);
    expect(statements.filter((sql) => /^\s*UPDATE "chats"/i.test(sql))).toHaveLength(1);
    expect(published).toEqual([`chats:${id}`]);
    expect(await chats().findById(id)).toMatchObject({ messageCount: LONG, lastMessageAt: at(0, (LONG - 1) * 1000), updatedAt: at(3) });
    expect(await chats().getTranscriptVersion(id)).toBeGreaterThan(before);
  });

  it('keeps a line posted, and a turn order changed, while it goes in', async () => {
    const [a, b] = [seat(0), seat(1)];
    const id = await emptyChat('The Interrupted Gallery', { participants: [a, b] });
    const posted = line(1, { content: 'Posted meanwhile.', participantId: a.id, createdAt: new Date().toISOString() });
    let versionSeen = 0;
    const finished = whileFilling(id, LONG, async () => {
      // The archive's order is there from the start, so this turn is taken from it.
      expect((await chats().findById(id))!.cycleOrderParticipantIds).toBe(JSON.stringify([a.id, b.id]));
      await chats().addMessage(id, posted);
      versionSeen = await chats().getTranscriptVersion(id);
    });

    await replayTranscript(chats(), id, lines(LONG), {
      ...ARCHIVE, rotation: { cycleOrderParticipantIds: JSON.stringify([a.id, b.id]) },
    });
    await finished();

    expect(await chats().findById(id)).toMatchObject({
      messageCount: LONG + 1,
      lastMessageAt: (posted as { createdAt: string }).createdAt,
      cycleOrderParticipantIds: JSON.stringify([b.id]),
    });
    // The window that posted has read that version already.
    expect(await chats().getTranscriptVersion(id)).toBeGreaterThan(versionSeen);
  });

  it('is last changed when a line was posted while it went in, and otherwise when the archive says', async () => {
    const posted = line(1, { content: 'Posted meanwhile.', createdAt: new Date().toISOString() });
    const id = await emptyChat('The Dated Gallery');
    const before = new Date().toISOString();
    const finished = whileFilling(id, LONG, () => chats().addMessage(id, posted));
    await replayTranscript(chats(), id, lines(LONG), ARCHIVE);
    await finished();
    expect((await chats().findById(id))!.updatedAt >= before).toBe(true);

    const quiet = await emptyChat('The Undisturbed Gallery');
    await replayTranscript(chats(), quiet, lines(LONG), ARCHIVE);
    expect((await chats().findById(quiet))!.updatedAt).toBe(at(3));
  });

  it('counts and dates a line posted while the chat is being counted', async () => {
    const id = await emptyChat('The Recounted Gallery');
    const posted = line(1, { content: 'Posted as it is counted.', createdAt: new Date().toISOString() });
    const real = chats().getLastPlayedMessageAt.bind(chats());
    const read = jest.spyOn(chats(), 'getLastPlayedMessageAt').mockImplementationOnce(async (chatId) => {
      const last = await real(chatId);
      await chats().addMessage(id, posted);
      return last;
    });
    await replayTranscript(chats(), id, lines(10), ARCHIVE);
    expect(await chats().findById(id)).toMatchObject({
      messageCount: 11, lastMessageAt: (posted as { createdAt: string }).createdAt,
    });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('stops, says that the chat is gone and leaves no line behind, when the chat is deleted while it goes in', async () => {
    const id = await emptyChat('The Demolished Gallery');
    const finished = whileFilling(id, LONG, () => chats().delete(id));
    const warnings: string[] = [];
    // It throws, so that a caller cannot go on as if the chat were here; the caller's insert policy says it once.
    await expect(replayWhatLands(chats(), { id, title: 'The Demolished Gallery' }, lines(LONG), ARCHIVE, 'restore', warnings))
      .rejects.toMatchObject({ name: 'TranscriptInsertError', stage: 'lines', chatGone: true });
    await finished();
    expect(warnings).toEqual([]);
    expect(rowsOf(id)).toEqual([]);
    expect(rowOf(id)).toBeUndefined();
  });

  it.each([
    ['', () => {}, 'chat-row'],
    [', also when a batch failed before that', () => { failInsert(5); }, 'lines'],
  ] as const)('says that the chat is gone when it is deleted while it is being counted%s', async (_also, before, stage) => {
    const id = await emptyChat('The Uncounted Gallery');
    before();
    const real: (chatId: string) => Promise<string | null> = chats().getLastPlayedMessageAt.bind(chats());
    jest.spyOn(chats(), 'getLastPlayedMessageAt').mockImplementationOnce(async (chatId): Promise<string | null> => {
      await chats().delete(id);
      return real(chatId);
    });
    await expect(replayWhatLands(chats(), { id, title: 'The Uncounted Gallery' }, lines(10), ARCHIVE, 'import', []))
      .rejects.toMatchObject({ stage, chatGone: true });
    expect(rowsOf(id)).toEqual([]);
  });

  it('keeps the batches before one that fails, and the import names the chat', async () => {
    const id = await emptyChat('The Flooded Gallery');
    await replayTranscript(chats(), id, lines(LONG), ARCHIVE);
    const file = await exportOf(id);
    failInsert(ROWS_PER_TRANSCRIPT_BATCH + 20);

    const result = await bringIn(file, 'duplicate');

    expect(result).toMatchObject({ success: true, imported: { chats: 1, messages: ROWS_PER_TRANSCRIPT_BATCH } });
    expect(result.warnings).toEqual([expect.stringMatching(new RegExp(`The Flooded Gallery.*${ROWS_PER_TRANSCRIPT_BATCH} of its ${LONG} line.*disk I/O error`))]);
    const copy = (await chats().findAll()).find((chat) => chat.title === 'The Flooded Gallery (imported)')!;
    expect(rowsOf(copy.id)).toHaveLength(ROWS_PER_TRANSCRIPT_BATCH);
    expect(copy).toMatchObject({ messageCount: ROWS_PER_TRANSCRIPT_BATCH, lastMessageAt: at(0, (ROWS_PER_TRANSCRIPT_BATCH - 1) * 1000) });
    expect(await chats().getTranscriptVersion(copy.id)).toBeGreaterThan(0);
  });

  it('puts the old chat back when an overwrite fails at any line', async () => {
    const id = await emptyChat('The Mended Gallery');
    await replayTranscript(chats(), id, lines(LONG), ARCHIVE);
    const file = await exportOf(id);
    const before = { chat: rowOf(id), rows: rowsOf(id) };
    const inserts = failInsert(LONG);
    const result = await bringIn(file, 'overwrite');
    expect(inserts.asked).toBe(LONG);
    expect(result.imported.chats).toBe(0);
    expect(result.warnings).toEqual([expect.stringContaining('Failed to import chat "The Mended Gallery"')]);
    expect({ chat: rowOf(id), rows: rowsOf(id) }).toEqual(before);
  });
});

describe('rows at fault', () => {
  it('are each left out and reported, and the rest land', async () => {
    const elsewhere = await emptyChat('Elsewhere');
    const taken = line(0);
    await chats().addMessage(elsewhere, taken);
    const id = await emptyChat('The Patched Gallery');
    const good = [line(1), line(2)];
    const event = { id: crypto.randomUUID(), type: 'system', systemEventType: 'TITLE_GENERATION', description: 'Titled', createdAt: at(1) } as never as ChatEvent;
    const damaged = line(3, { role: 'NARRATOR_OF_NOTHING' });
    const rows = [good[0], damaged, taken, null as never, good[1], good[1], event];

    const warnings: string[] = [];
    const report = await replayWhatLands(chats(), { id, title: 'The Patched Gallery' }, rows, ARCHIVE, 'restore', warnings);

    expect(report).toMatchObject({ landed: [good[0].id, good[1].id, event.id], messages: 2 });
    expect(report.refused.map(({ id: refused, reason }) => [refused, reason])).toEqual([
      [damaged.id, 'invalid'], ['', 'invalid'], [taken.id, 'duplicate-id'], [good[1].id, 'duplicate-id'],
    ]);
    expect(warnings).toHaveLength(4);
    for (const warning of warnings) expect(warning).toContain('Failed to restore message in chat "The Patched Gallery"');
    expect(rowsOf(elsewhere)).toHaveLength(1);
    expect(await chats().findById(id)).toMatchObject({ messageCount: 2, lastMessageAt: at(0, 2000) });
  });

  it('include a row that another constraint refuses', async () => {
    const id = await emptyChat('The Keyed Gallery');
    failInsert(2, 'SQLITE_CONSTRAINT_FOREIGNKEY');
    const rows = lines(5);
    const report = await replayTranscript(chats(), id, rows, ARCHIVE);
    expect(report).toMatchObject({ messages: 4, refused: [{ id: rows[1].id, reason: 'constraint' }] });
    expect(report.landed).toEqual([0, 2, 3, 4].map((index) => rows[index].id));
    expect(rowsOf(id)).toHaveLength(4);
  });
});

describe('the dates', () => {
  it('are now when the caller says so, but nobody spoke when nobody did', async () => {
    const before = new Date().toISOString();
    const spoken = await emptyChat('A Seeded Room');
    await replayTranscript(chats(), spoken, lines(3), { dates: { kind: 'now' }, rotation: null });
    const chat = (await chats().findById(spoken))!;
    expect(chat.lastMessageAt! >= before && chat.updatedAt >= before).toBe(true);

    const silent = await emptyChat('A Quiet Room', { lastMessageAt: at(9) });
    await replayTranscript(chats(), silent, [line(1, { systemSender: 'host' })], { dates: { kind: 'now' }, rotation: null });
    expect((await chats().findById(silent))!.lastMessageAt ?? null).toBeNull();
  });

  it.each([
    ['is refused by the disk', sqliteError('SQLITE_IOERR_READ')],
    // Its words are those of a database that cannot answer. The insert's own error repeats them, and must keep its class.
    ['finds no table', new RepositoryReadError('chat_messages', 'Error reading the last line', { cause: sqliteError('SQLITE_ERROR', 'no such table: chat_messages') })],
  ])('stand as they were when the read of the last line %s, and the version rises all the same', async (_what, failure) => {
    const id = await emptyChat('An Unread Room', { lastMessageAt: at(9) });
    jest.spyOn(chats(), 'getLastPlayedMessageAt').mockRejectedValue(failure);
    const warnings: string[] = [];
    // A window can hold a version above the clock, when the clock was set back.
    const versionFloor = Date.now() + DAY;
    const report = await replayWhatLands(chats(), { id, title: 'An Unread Room' }, lines(3), { ...ARCHIVE, versionFloor }, 'import', warnings);
    expect(report.messages).toBe(3);
    expect(warnings).toEqual([expect.stringContaining('last-activity date and message count of chat "An Unread Room"')]);
    expect(await chats().findById(id)).toMatchObject({ messageCount: 3, lastMessageAt: at(9), updatedAt: at(3) });
    expect(await chats().getTranscriptVersion(id)).toBe(versionFloor + 1);
  });

  it('are the archive\'s for a chat with no lines at all', async () => {
    const id = await emptyChat('An Empty Room');
    expect(await replayTranscript(chats(), id, [], ARCHIVE)).toEqual({ landed: [], messages: 0, refused: [] });
    expect(await chats().findById(id)).toMatchObject({ messageCount: 0, updatedAt: at(3) });
  });
});

describe('L114: every way in that replays a transcript', () => {
  const FEW = 20;
  const MANY = 2000;
  /** A line about as long as a reply is, no two alike. */
  const words = (n: number) => `Line ${n}. ${Array.from({ length: 180 }, (_, word) => `lamp${(n * 31 + word * 7) % 997}`).join(' ')}`;
  const spoken = (count: number) => Array.from({ length: count }, (_, n) => line(n, { content: words(n) }));
  const tavern = (count: number) => ({
    messages: Array.from({ length: count }, (_, n) =>
      ({ name: n % 2 ? 'Hesper' : 'Tobiah', is_user: n % 2 === 0, is_name: true, send_date: Date.parse(at(0, n * 1000)), mes: words(n) })),
  });
  const seated = () => ({ ...seat(0), characterId: hesper });
  let hesper: string;
  let tobiah: string;
  let connectionProfileId: string;

  beforeAll(async () => {
    const make = async (name: string) => (await getRepositories().characters.create({ name } as never)).id;
    [hesper, tobiah] = [await make('Hesper'), await make('Tobiah')];
    connectionProfileId = (await getRepositories().connections.create({
      name: 'A Quiet Profile', provider: 'OPENAI', modelName: 'gpt-4o', parameters: {},
    } as never)).id;
  });

  async function filled(count: number) {
    const id = await emptyChat('The Counted Gallery', { participants: [seated()] });
    await replayTranscript(chats(), id, spoken(count), ARCHIVE);
    return id;
  }

  /** Get everything ready, and answer the replay itself, which answers the id of the chat it filled. */
  const WAYS: Array<[string, (count: number) => Promise<() => Promise<string>>]> = [
    ['a .qtap import', async (count) => {
      const id = await filled(count);
      const file = await exportOf(id);
      await chats().delete(id);
      const here = new Set((await chats().findAll()).map((chat) => chat.id));
      return async () => { await bringIn(file, 'skip'); return (await chats().findAll()).find((chat) => !here.has(chat.id))!.id; };
    }],
    ['a restore', async (count) => {
      for (const chat of await chats().findAll()) await chats().delete(chat.id);
      const id = await filled(count);
      const { zipPath } = await createBackup(SINGLE_USER_ID);
      await chats().delete(id);
      return async () => {
        await restore(zipPath, { mode: 'new-account' });
        fs.rmSync(zipPath, { force: true });
        return (await chats().findAll())[0].id;
      };
    }],
    ['the SillyTavern wizard', async (count) => async () => (await importMultiCharacterChat(SINGLE_USER_ID, {
      chatData: tavern(count),
      mappings: [
        { speakerName: 'Tobiah', isUser: true, mappingType: 'existing_character', entityId: tobiah, controlledBy: 'user' },
        { speakerName: 'Hesper', isUser: false, mappingType: 'existing_character', entityId: hesper, controlledBy: 'llm' },
      ],
      defaultConnectionProfileId: connectionProfileId,
    } as never, getRepositories())).chat.id],
    ['a one-character SillyTavern import', async (count) => async () => (await importLegacyChat(
      { chatData: tavern(count), characterId: hesper, connectionProfileId } as never, getRepositories(),
    )).chat.id],
    ['Continue Elsewhere', async (count) => {
      const sourceChatId = await filled(count);
      const newChatId = await emptyChat('The Next Gallery', { participants: [seated()] });
      return async () => {
        await applyChatContinuation({ newChatId, sourceChatId, sourceLedger: EMPTY_DISGUISE_LEDGER, userId: SINGLE_USER_ID, repos: getRepositories() });
        return newChatId;
      };
    }],
  ];

  /** What the replay of `count` lines asks of the chat's row; the time is for the log alone. */
  async function costOf(prepareReplay: (count: number) => Promise<() => Promise<string>>, count: number) {
    const replay = await prepareReplay(count);
    const real = db();
    const prepare = real.prepare.bind(real);
    const statements: string[] = [];
    const spy = jest.spyOn(real, 'prepare').mockImplementation(((sql: string) => { statements.push(sql); return prepare(sql); }) as never);
    published.length = 0;
    const started = performance.now();
    let longestHold = 0;
    let last = started;
    let watching = true;
    const turn = () => {
      longestHold = Math.max(longestHold, performance.now() - last);
      last = performance.now();
      if (watching) setImmediate(turn);
    };
    setImmediate(turn);
    const id = await replay();
    watching = false;
    spy.mockRestore();
    expect(rowsOf(id).length).toBeGreaterThanOrEqual(count);
    return {
      cost: {
        counts: statements.filter((sql) => /SELECT COUNT[\s\S]*chat_messages/i.test(sql)).length,
        chatRowWrites: statements.filter((sql) => /^\s*UPDATE "chats"/i.test(sql)).length,
        announcements: published.filter((topic) => topic === `chats:${id}`).length,
      },
      time: `${count} lines in ${Math.round(performance.now() - started)} ms, longest hold ${Math.round(longestHold)} ms`,
    };
  }

  it.each(WAYS)('counts the lines, writes the chat row and announces it as often for 2,000 lines as for 20: %s', async (name, prepareReplay) => {
    const few = await costOf(prepareReplay, FEW);
    const many = await costOf(prepareReplay, MANY);
    process.stdout.write(`${name}: ${many.time}\n`);
    expect(many.cost).toEqual(few.cost);
    expect(many.cost.counts).toBeGreaterThan(0);
  }, 240_000);
});
