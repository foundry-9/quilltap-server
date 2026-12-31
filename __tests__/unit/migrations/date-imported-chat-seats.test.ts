/**
 * date-imported-chat-seats-v1: an import before 5.1 dated a SillyTavern chat's
 * seats, and any chat's `lastMessageAt`, by its own clock. The seats take the
 * date of the oldest line and `lastMessageAt` that of the last one. Real SQLite,
 * and every case is judged as a file's rows too (`RowRepair.onFile`), so the
 * migration and the repair cannot part ways.
 *
 * Guards: migrations/scripts/date-imported-chat-seats-v1.ts, migrations/lib/chat-dates.ts
 */

import path from 'path';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/progress', () => ({ reportProgress: jest.fn() }));

jest.mock('../../../migrations/lib/database-utils', () => {
  const actual = jest.requireActual('../../../migrations/lib/database-utils');
  const mainDb = () => (global as Record<string, any>).__testMainDb;
  return {
    isSQLiteBackend: jest.fn(() => true),
    getSQLiteDatabase: jest.fn(() => mainDb()),
    sqliteTableExists: jest.fn((table: string) => actual.tableExists(mainDb(), table)),
    getSQLiteTableColumns: jest.fn((table: string) => mainDb().prepare(`PRAGMA table_info("${table}")`).all()),
  };
});

import { dateImportedChatSeatsMigration as migration } from '../../../migrations/scripts/date-imported-chat-seats-v1';
import { dateImportedChatSeats } from '../../../migrations/lib/row-repairs/chat-dates';
import type { FileRow } from '../../../migrations/lib/row-repairs';
import { applySchema, type SchemaSnapshot } from '../../../migrations/bootstrap/schema-snapshot';
import { logger } from '../../../migrations/lib/logger';
import { reportProgress } from '../../../migrations/lib/progress';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));
const SNAPSHOT: SchemaSnapshot = require('../../../migrations/bootstrap/current-schema.generated.json');

const SWIPE = '2023-11-16T07:44:00.000Z';
const FIRST = '2023-11-16T07:45:00.000Z';
const LAST = '2023-11-16T09:00:00.000Z';
/** The seats are dated when the import begins, the chat when it is made, and the last line written ends the import. */
const SEATED = '2026-05-01T10:00:00.000Z';
const IMPORTED = '2026-05-01T10:00:02.000Z';
const DONE = '2026-05-01T10:00:09.000Z';
const LATER = '2026-06-01T10:00:00.000Z';
const LATER_STILL = '2026-06-02T10:00:00.000Z';

let db: any;
let nextId = 0;

interface TestChat {
  participants?: unknown;
  createdAt?: unknown;
  lastMessageAt?: unknown;
  sillyTavernMetadata?: unknown;
  messages: FileRow[];
}

const seat = (id: string, createdAt: unknown, more: FileRow = {}): FileRow =>
  ({ id, type: 'CHARACTER', characterId: `character-of-${id}`, createdAt, updatedAt: createdAt, ...more });
const line = (createdAt: unknown, participantId: string | null = null, more: FileRow = {}): FileRow =>
  ({ type: 'message', role: participantId === 'keeper' ? 'ASSISTANT' : 'USER', participantId, createdAt, ...more });
const notice = (createdAt: string, systemKind: string, hostEvent: object | null = null): FileRow =>
  ({ type: 'message', role: 'ASSISTANT', systemSender: 'host', systemKind, participantId: null, createdAt, hostEvent });

const imported = (): TestChat => ({
  participants: [seat('visitor', SEATED), seat('keeper', SEATED)],
  createdAt: IMPORTED,
  lastMessageAt: DONE,
  // What the importers wrote for a file whose own record was empty.
  sillyTavernMetadata: {},
  messages: [line(FIRST, 'visitor'), line(LAST, 'keeper')],
});

/** The chat as stored, its row of another shape where the case says so. */
function insert(id: string, chat: TestChat): void {
  const participants = typeof chat.participants === 'string' || chat.participants == null ? chat.participants ?? null : JSON.stringify(chat.participants);
  const metadata = typeof chat.sillyTavernMetadata === 'string' ? chat.sillyTavernMetadata : chat.sillyTavernMetadata && JSON.stringify(chat.sillyTavernMetadata);
  db.prepare(`INSERT INTO chats (id, userId, title, participants, sillyTavernMetadata, lastMessageAt, createdAt, updatedAt) VALUES (?, 'u', 'A chat', ?, ?, ?, ?, ?)`)
    .run(id, participants, metadata ?? null, chat.lastMessageAt ?? null, chat.createdAt ?? IMPORTED, IMPORTED);
  const addLine = db.prepare(`INSERT INTO chat_messages (id, chatId, type, role, systemSender, systemKind, hostEvent, participantId, swipeGroupId, swipeIndex, createdAt)
    VALUES (@id, @chatId, @type, @role, @systemSender, @systemKind, @hostEvent, @participantId, @swipeGroupId, @swipeIndex, @createdAt)`);
  for (const message of chat.messages) {
    addLine.run({
      systemSender: null, systemKind: null, swipeGroupId: null, swipeIndex: null, ...message,
      hostEvent: message.hostEvent ? JSON.stringify(message.hostEvent) : null, id: `line-${nextId++}`, chatId: id,
    });
  }
}

const wholeRow = (id: string) => db.prepare('SELECT * FROM chats WHERE id = ?').get(id);

/**
 * Judge a chat by the migration and as a row of a file, twice each, and answer
 * what it became. Fails when the two disagree, when a second run changes
 * anything, or when the migration touches another column or a line.
 */
async function mended(chat: TestChat): Promise<{ seats: unknown; lastMessageAt: unknown; changed: boolean; unreadable: number }> {
  const id = `chat-${nextId++}`;
  insert(id, chat);
  const before = wholeRow(id);
  const linesBefore = db.prepare('SELECT * FROM chat_messages ORDER BY id').all();
  expect(await migration.run()).toMatchObject({ success: true });
  const after = wholeRow(id);
  const counts = jest.mocked(logger.info).mock.calls.at(-1)![1] as { changed: number; unreadable: number };
  expect({ ...after, participants: before.participants, lastMessageAt: before.lastMessageAt }).toEqual(before);
  expect(db.prepare('SELECT * FROM chat_messages ORDER BY id').all()).toEqual(linesBefore);
  expect(await migration.run()).toMatchObject({ success: true, itemsAffected: 0 });
  expect(wholeRow(id)).toEqual(after);

  const file: FileRow = { id, createdAt: IMPORTED, updatedAt: IMPORTED, ...chat };
  const asGiven = structuredClone(file);
  const chats = [file];
  const report = await dateImportedChatSeats.onFile!({ chats, timeZone: jest.fn(), messageDates: jest.fn() });
  expect(file).toEqual(asGiven);
  const row = chats[0];
  expect(row).toEqual({ ...asGiven, participants: row.participants, lastMessageAt: row.lastMessageAt });
  expect(report).toEqual({ changed: counts.changed, skipped: counts.unreadable });
  expect(await dateImportedChatSeats.onFile!({ chats, timeZone: jest.fn(), messageDates: jest.fn() })).toMatchObject({ changed: 0 });
  expect(row.lastMessageAt ?? null).toEqual(after.lastMessageAt);
  if (Array.isArray(chat.participants)) expect(row.participants).toEqual(JSON.parse(after.participants));
  else expect([row.participants, after.participants]).toEqual([chat.participants, before.participants]);

  return {
    seats: Array.isArray(row.participants) ? row.participants.map((one: any) => one?.createdAt) : row.participants,
    lastMessageAt: after.lastMessageAt,
    changed: counts.changed > 0,
    unreadable: counts.unreadable,
  };
}

const untouched = (chat: TestChat, unreadable = 0) => ({
  seats: Array.isArray(chat.participants) ? chat.participants.map((one) => one?.createdAt) : chat.participants,
  lastMessageAt: chat.lastMessageAt ?? null,
  changed: false,
  unreadable,
});

beforeEach(() => {
  jest.mocked(reportProgress).mockClear();
  jest.mocked(logger.info).mockClear();
  db = new Database(':memory:');
  applySchema(db, SNAPSHOT.databases.main);
  // The search index's trigger calls a function that only an open instance has.
  for (const { name } of db.prepare(`SELECT name FROM sqlite_master WHERE type = 'trigger'`).all()) db.exec(`DROP TRIGGER "${name}"`);
  (global as Record<string, unknown>).__testMainDb = db;
});

afterEach(() => {
  db.close();
  delete (global as Record<string, unknown>).__testMainDb;
});

describe('a chat that came from SillyTavern', () => {
  it('its seats take the date of the oldest line, and its last activity that of the last', async () => {
    expect(await mended(imported())).toEqual({ seats: [FIRST, FIRST], lastMessageAt: LAST, changed: true, unreadable: 0 });
  });

  it('the oldest line can be a swipe, and stand anywhere', async () => {
    const chat = imported();
    chat.messages.push(line(SWIPE, 'keeper', { swipeGroupId: 'swipe-1', swipeIndex: 0 }));
    expect(await mended(chat)).toMatchObject({ seats: [SWIPE, SWIPE], lastMessageAt: LAST });
  });

  it('lines with no seat on record, as every import before 5.0 left them, count too', async () => {
    const chat = imported();
    chat.messages = [line(FIRST), line(LAST, null, { role: 'ASSISTANT' })];
    expect(await mended(chat)).toMatchObject({ seats: [FIRST, FIRST], lastMessageAt: LAST });
  });

  it('whoever joined after the import keeps their date, and a chat that went on keeps its last activity', async () => {
    const chat = imported();
    (chat.participants as FileRow[]).push(seat('newcomer', LATER, { status: 'removed' }));
    chat.messages.push(line(LATER_STILL, 'newcomer'));
    chat.lastMessageAt = LATER_STILL;
    expect(await mended(chat)).toEqual({ seats: [FIRST, FIRST, LATER], lastMessageAt: LATER_STILL, changed: true, unreadable: 0 });
  });

  it('nothing else of a seat changes', async () => {
    const chat = imported();
    chat.participants = [seat('keeper', SEATED, { displayOrder: 3, joinScenario: null, note: 'é "quoted"' })];
    chat.messages = [line(FIRST), line(LAST, 'keeper')];
    insert('whole', chat);
    await migration.run();
    expect(JSON.parse(wholeRow('whole').participants)).toEqual([{ ...(chat.participants as FileRow[])[0], createdAt: FIRST }]);
  });
});

describe('the seats of any other chat keep their dates', () => {
  const ordinary = (): TestChat => ({
    participants: [seat('visitor', SEATED), seat('keeper', SEATED)],
    createdAt: SEATED,
    lastMessageAt: LATER_STILL,
    messages: [line(IMPORTED, 'keeper'), line(LATER_STILL, 'visitor')],
  });

  it('an ordinary chat', async () => {
    expect(await mended(ordinary())).toEqual(untouched(ordinary()));
  });

  it('a late joiner', async () => {
    const chat = ordinary();
    (chat.participants as FileRow[]).push(seat('newcomer', LATER));
    expect(await mended(chat)).toEqual(untouched(chat));
  });

  it('a removed seat that came back', async () => {
    const chat = ordinary();
    chat.messages.push(
      notice(DONE, 'participation', { participantId: 'keeper', toStatus: 'removed' }),
      notice(LATER, 'participation', { participantId: 'keeper', toStatus: 'active' }),
    );
    expect(await mended(chat)).toEqual(untouched(chat));
  });

  it('a continuation made here, even with a cast of nothing but late joiners', async () => {
    const chat: TestChat = {
      participants: [seat('visitor', LATER), seat('keeper', LATER)],
      // As it would be were it exported and imported again: only the Host's link tells.
      createdAt: LATER_STILL,
      lastMessageAt: LATER,
      sillyTavernMetadata: {},
      messages: [notice(SEATED, 'continuation-from'), line(IMPORTED, 'visitor'), line(LATER, 'keeper')],
    };
    expect(await mended(chat)).toEqual(untouched(chat));
  });

  it('an imported chat whose first cast is gone from it, as a removal before 3.3 left it', async () => {
    const chat: TestChat = { ...ordinary(), sillyTavernMetadata: {} };
    chat.participants = [seat('newcomer', LATER)];
    chat.messages = [line(IMPORTED, null, { role: 'ASSISTANT' }), line(LATER_STILL, 'newcomer')];
    expect(await mended(chat)).toEqual(untouched(chat));
  });

  it('the same chat once it was exported and imported, where the gone seat still has its line', async () => {
    const chat: TestChat = { ...ordinary(), sillyTavernMetadata: {} };
    chat.participants = [seat('newcomer', LATER)];
    chat.createdAt = LATER_STILL;
    expect(await mended(chat)).toEqual(untouched(chat));
  });
});

describe('only a chat that carries its SillyTavern record is an import', () => {
  /** Written by 2.0, whose lines name no seat; its first cast was removed, and a restore dated the chat by its own clock. */
  const restoredOld = (): TestChat => ({
    participants: [seat('newcomer', '2026-02-01T10:00:00.000Z')],
    createdAt: IMPORTED,
    lastMessageAt: DONE,
    messages: [line('2025-12-02T10:00:00.000Z'), line('2025-12-02T10:01:00.000Z', null, { role: 'ASSISTANT' })],
  });

  it('a late joiner left alone in a native chat keeps the date it joined, and lastMessageAt is still mended', async () => {
    expect(await mended(restoredOld())).toEqual({
      seats: ['2026-02-01T10:00:00.000Z'], lastMessageAt: '2025-12-02T10:01:00.000Z', changed: true, unreadable: 0,
    });
  });

  it('a continuation that lost the Host\'s link and came back from an old .qtap file', async () => {
    const chat: TestChat = {
      participants: [seat('visitor', LAST), seat('keeper', LAST)],
      createdAt: IMPORTED,
      lastMessageAt: LAST,
      messages: [line(FIRST, 'visitor'), line(LAST, 'keeper')],
    };
    expect(await mended(chat)).toEqual(untouched(chat));
  });

  it.each<[string, unknown, string]>([
    ['a record', { note_prompt: 'fog' }, FIRST],
    ['an empty record, from a file that had none, by the wizard', {}, FIRST],
    ['NULL: a native chat, or a one-character import of a file with no record', null, SEATED],
    ['the word null', 'null', SEATED],
    ['empty text', '', SEATED],
  ])('%s', async (_what, sillyTavernMetadata, becomes) => {
    expect(await mended({ ...imported(), sillyTavernMetadata })).toMatchObject({ seats: [becomes, becomes], lastMessageAt: LAST });
  });
});

describe('lastMessageAt, in every chat', () => {
  it('a chat that came from a .qtap file is mended, and its seats keep the dates of the file', async () => {
    const chat: TestChat = {
      participants: [seat('visitor', SWIPE), seat('keeper', FIRST)],
      createdAt: IMPORTED,
      lastMessageAt: DONE,
      messages: [line(FIRST, 'visitor'), line(LAST, 'keeper'), notice(LATER, 'participation')],
    };
    expect(await mended(chat)).toEqual({ seats: [SWIPE, FIRST], lastMessageAt: LAST, changed: true, unreadable: 0 });
  });

  it('so is a continuation that came from a .qtap file', async () => {
    const chat: TestChat = {
      participants: [seat('visitor', LAST), seat('keeper', LAST)],
      createdAt: IMPORTED,
      lastMessageAt: DONE,
      messages: [notice(SWIPE, 'continuation-from'), line(FIRST, 'visitor'), line(LAST, 'keeper')],
    };
    expect(await mended(chat)).toEqual({ seats: [LAST, LAST], lastMessageAt: LAST, changed: true, unreadable: 0 });
  });

  it.each([
    ['an hour after the last line', '2023-11-16T10:00:00.000Z', '2023-11-16T10:00:00.000Z'],
    ['more than an hour after it', '2023-11-16T10:00:00.001Z', LAST],
    ['before it', FIRST, FIRST],
    ['never', null, null],
  ])('stored as %s', async (_what, stored, becomes) => {
    const chat = { ...imported(), participants: [seat('keeper', SWIPE)], lastMessageAt: stored };
    expect(await mended(chat)).toMatchObject({ lastMessageAt: becomes, seats: [SWIPE] });
  });

  it('a chat in which no character spoke keeps what it has', async () => {
    const chat = { ...imported(), messages: [notice(FIRST, 'participation'), line(FIRST, 'keeper', { role: 'TOOL' })] };
    expect(await mended(chat)).toEqual(untouched(chat));
  });
});

describe('rows an older version wrote', () => {
  it.each<[string, Partial<TestChat>, number]>([
    ['no lines', { messages: [] }, 0],
    ['no seats', { participants: [], lastMessageAt: LAST }, 0],
    ['a cast that is null', { participants: null, lastMessageAt: LAST }, 1],
    ['a cast that is no JSON', { participants: '[{"id":', lastMessageAt: LAST }, 1],
    ['a cast that is no list', { participants: { keeper: { createdAt: SEATED } }, lastMessageAt: LAST }, 1],
    ['a cast with a hole in it', { participants: [null, seat('keeper', SEATED)], lastMessageAt: LAST }, 1],
    ['a seat with no date', { participants: [seat('visitor', null), seat('keeper', SEATED)], lastMessageAt: LAST }, 1],
    ['a seat dated by a number', { participants: [seat('visitor', 1777629600000), seat('keeper', SEATED)], lastMessageAt: LAST }, 1],
    ['a chat with no usable date of its own', { createdAt: 'yesterday', lastMessageAt: LAST }, 0],
    ['a last activity that is no date', { participants: [seat('keeper', SWIPE)], lastMessageAt: 'recently' }, 0],
    ['no line with a usable date', { messages: [line('7:45am', 'visitor'), line('1700120700000', 'keeper')] }, 1],
  ])('%s: left alone', async (_what, shape, unreadable) => {
    const chat = { ...imported(), ...shape };
    expect(await mended(chat)).toEqual(untouched(chat, unreadable));
  });

  it('a line whose date cannot be read: the seats go by the others, and which line is the last is not guessed', async () => {
    const chat = imported();
    chat.messages.push(line('2024-01-01 07:45:00', 'keeper'));
    expect(await mended(chat)).toEqual({ seats: [FIRST, FIRST], lastMessageAt: DONE, changed: true, unreadable: 1 });
  });

  it('a date with another zone is the moment it names', async () => {
    const chat = imported();
    chat.messages.push(line('2023-11-16T08:00:00+02:00', 'visitor'));
    expect(await mended(chat)).toMatchObject({ seats: ['2023-11-16T06:00:00.000Z', '2023-11-16T06:00:00.000Z'] });
  });

  it('a file\'s chat with no list of lines, and a row that is no chat, are passed over', async () => {
    const chats = [null, 'x', { ...imported(), messages: 'none' }, { ...imported(), messages: [null, 7, ...imported().messages] }] as FileRow[];
    expect(await dateImportedChatSeats.onFile!({ chats, timeZone: jest.fn(), messageDates: jest.fn() })).toEqual({ changed: 1, skipped: 0 });
    expect(chats[3].lastMessageAt).toBe(LAST);
  });
});

describe('over the whole table', () => {
  it('a damaged chat does not stop the others, every page is read, and the log counts without naming', async () => {
    const chats = 450;
    db.transaction(() => {
      for (let at = 0; at < chats; at += 1) insert(`many-${at}`, { ...imported(), ...(at === 3 && { participants: '{' }) });
      db.prepare(`DELETE FROM chats WHERE id = 'many-10'`).run();
    })();
    const reads = jest.spyOn(db, 'prepare');
    const result = await migration.run();

    expect(result).toMatchObject({ success: true, itemsAffected: chats - 1 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM chats WHERE lastMessageAt = ?').get(LAST)).toEqual({ n: chats - 1 });
    expect(jest.mocked(logger.info).mock.calls).toEqual([['Dated imported chats by their own messages', {
      context: 'migration.date-imported-chat-seats-v1', chats: chats - 1, changed: chats - 1, seatsDated: chats - 2, lastMessageAtMoved: chats - 1, unreadable: 1,
    }]]);
    expect(jest.mocked(reportProgress).mock.calls).toEqual([[200, 449, 'chats'], [400, 449, 'chats'], [449, 449, 'chats']]);
    // Five statements for the run, and the lines of a page come by the index on their chat.
    expect(reads.mock.calls.length).toBe(5 + 1);
    const lines = reads.mock.calls.map(([sql]) => String(sql)).find((sql) => sql.includes('"chat_messages"'))!;
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${lines}`).all('[]') as Array<{ detail: string }>;
    expect(plan.map((step) => step.detail)).toContainEqual(expect.stringContaining('USING INDEX idx_chat_messages_chatId'));
  });

  it('a run that fails reports what it stored, and not the page that was rolled back', async () => {
    db.transaction(() => { for (let at = 0; at < 380; at += 1) insert(`many-${at}`, imported()); })();
    db.exec(`CREATE TRIGGER refuse BEFORE UPDATE OF lastMessageAt ON chats WHEN OLD.id = 'many-350' BEGIN SELECT RAISE(ABORT, 'no room'); END`);
    expect(await migration.run()).toMatchObject({ success: false, itemsAffected: 200 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM chats WHERE lastMessageAt = ?').get(LAST)).toEqual({ n: 200 });
  });

  it('a cast of 200,000 seats is judged', async () => {
    const participants = Array.from({ length: 200_000 }, (_, at) => ({ id: `seat-${at}`, createdAt: SEATED }));
    const chats = [{ ...imported(), participants, messages: [line(FIRST), line(LAST)] }] as unknown as FileRow[];
    expect(await dateImportedChatSeats.onFile!({ chats, timeZone: jest.fn(), messageDates: jest.fn() })).toEqual({ changed: 1, skipped: 0 });
    expect((chats[0].participants as FileRow[]).every((one) => one.createdAt === FIRST)).toBe(true);
  });

  it('a write that fails leaves its page as it was, and the next start does the whole again', async () => {
    insert('one', imported());
    insert('two', imported());
    const before = [wholeRow('one'), wholeRow('two')];
    db.exec(`CREATE TRIGGER refuse BEFORE UPDATE OF lastMessageAt ON chats WHEN OLD.id = 'two' BEGIN SELECT RAISE(ABORT, 'no room'); END`);
    expect(await migration.run()).toMatchObject({ success: false, error: expect.stringContaining('no room') });
    expect([wholeRow('one'), wholeRow('two')]).toEqual(before);
    expect(await migration.shouldRun()).toBe(true);
    db.exec('DROP TRIGGER refuse');
    expect(await migration.run()).toMatchObject({ success: true, itemsAffected: 2 });
  });

  it('asks to run where there are chats, and never throws for a table or column that is missing', async () => {
    expect(await migration.shouldRun()).toBe(false);
    insert('one', imported());
    expect(await migration.shouldRun()).toBe(true);
    db.exec('ALTER TABLE chat_messages RENAME COLUMN systemKind TO spoiled');
    expect(await migration.shouldRun()).toBe(false);
    db.exec('DROP TABLE chat_messages');
    expect(await migration.shouldRun()).toBe(false);
  });
});
