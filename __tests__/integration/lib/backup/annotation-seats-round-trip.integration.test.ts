/**
 * An annotation keeps the seat that wrote it (#1017) through a backup and a
 * .qtap file, so two characters of one name each keep their note. Rows written
 * before 5.0.3 name no seat; a restore and an import fill it in where the
 * migration would have. A note outlives its seat, and goes with its chat.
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
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { executeImport } from '@/lib/import/quilltap-import-service';

const SEATED = '2026-01-01T00:00:00.000Z';

let instance: RealInstance;
const repos = () => getRepositories();
const db = () => getRawDatabase()!;

const notesOf = (chatId: string) => db().prepare(
  'SELECT "participantId", "characterName", "content" FROM "conversation_annotations" WHERE "chatId" = ? ORDER BY "content"',
).all(chatId) as Array<{ participantId: string | null; characterName: string; content: string }>;
const seatsOf = async (chatId: string) => (await repos().chats.findById(chatId))!.participants.map((p) => p.id);

async function chatOf(title: string, seatCount: number) {
  const seats = Array.from({ length: seatCount }, () => crypto.randomUUID());
  const chat = await repos().chats.create({
    title,
    participants: seats.map((id, displayOrder) => ({
      id, type: 'CHARACTER', characterId: crypto.randomUUID(), displayOrder, isActive: true, createdAt: SEATED, updatedAt: SEATED,
    })),
  } as any);
  await repos().chats.addMessage(chat.id, {
    id: crypto.randomUUID(), type: 'message', role: 'USER', content: 'Good evening.', attachments: [], createdAt: SEATED,
  } as any);
  return { chat, seats };
}
const annotate = (chatId: string, participantId: string | null, content: string) =>
  repos().conversationAnnotations.upsert({ chatId, messageIndex: 0, participantId, characterName: 'Tobias Wren', content });

/** Two seats of one name, each with a note, beside one from before 5.0.3 that either may have written. */
async function sharedName(title: string) {
  const { chat, seats } = await chatOf(title, 2);
  await annotate(chat.id, seats[0], '1 first');
  await annotate(chat.id, seats[1], '2 second');
  await annotate(chat.id, null, '3 old');
  return { chat, seats };
}
/** One seat, and a note from before 5.0.3. */
async function soleWriter(title: string) {
  const { chat, seats } = await chatOf(title, 1);
  await annotate(chat.id, null, 'old');
  return { chat, seats };
}
const expected = ([first, second]: string[]) => [
  { participantId: first, characterName: 'Tobias Wren', content: '1 first' },
  { participantId: second, characterName: 'Tobias Wren', content: '2 second' },
  { participantId: null, characterName: 'Tobias Wren', content: '3 old' },
];

const exportOf = async (id: string): Promise<any> => assembleExportFromStream((async function* () {
  const selection = { type: 'chats', scope: 'selected', selectedIds: [id], includeMemories: false } as any;
  for await (const record of streamExportRecords(selection)) yield JSON.parse(JSON.stringify(record));
})() as any);
const importIt = (file: any, conflictStrategy: string) =>
  executeImport(SINGLE_USER_ID, file, { conflictStrategy, includeMemories: false, includeRelatedEntities: false } as any);

beforeAll(async () => { instance = await startRealInstance('annotation-seats'); }, 240_000);
afterAll(async () => { await instance?.stop(); });

it('a backup restores each note to its seat, in both modes', async () => {
  const shared = await sharedName('The Twin Barometers');
  const sole = await soleWriter('The Lone Barometer');
  const { zipPath } = await createBackup(SINGLE_USER_ID);
  try {
    const replaced = await restore(zipPath, { mode: 'replace' });
    expect(replaced.warnings.filter((warning) => /annotation/i.test(warning))).toEqual([]);
    expect(notesOf(shared.chat.id)).toEqual(expected(shared.seats));
    expect(notesOf(sole.chat.id)).toEqual([expect.objectContaining({ participantId: sole.seats[0], content: 'old' })]);

    // Beside the originals, every id is new, the seats' included.
    await restore(zipPath, { mode: 'new-account' });
    const copyOf = (title: string, id: string) =>
      (db().prepare('SELECT "id" FROM "chats" WHERE "title" LIKE ? AND "id" <> ?').get(`${title}%`, id) as { id: string }).id;
    const copy = copyOf('The Twin Barometers', shared.chat.id);
    const seats = await seatsOf(copy);
    expect(seats).toHaveLength(2);
    expect(seats).not.toContain(shared.seats[0]);
    expect(notesOf(copy)).toEqual(expected(seats));
    const soleCopy = copyOf('The Lone Barometer', sole.chat.id);
    expect(notesOf(soleCopy)[0].participantId).toBe((await seatsOf(soleCopy))[0]);
  } finally {
    fs.rmSync(zipPath, { force: true });
  }
}, 240_000);

it.each(['overwrite', 'duplicate'])('a .qtap file brings each note back to its seat (%s)', async (strategy) => {
  const { chat, seats } = await sharedName(`The Paired Hygrometers, ${strategy}`);
  const file = await exportOf(chat.id);
  await annotate(chat.id, seats[0], '1 changed since');

  const result = await importIt(file, strategy);

  expect(result.warnings).toEqual([]);
  expect(result.imported.conversationAnnotations).toBe(3);
  if (strategy === 'overwrite') {
    expect(notesOf(chat.id)).toEqual(expected(seats));
    return;
  }
  const copy = db().prepare('SELECT "id" FROM "chats" WHERE "title" = ?').get(`${chat.title} (imported)`) as { id: string };
  expect(notesOf(copy.id)).toEqual(expected(await seatsOf(copy.id)));
  expect(notesOf(chat.id)[0].content).toBe('1 changed since');
});

it('an older .qtap file, which names no seats, gets the ones that are certain', async () => {
  const sole = await soleWriter('The Solitary Sundial');
  const file = await exportOf(sole.chat.id);
  for (const note of file.data.conversationAnnotations) delete note.participantId;
  expect((await importIt(file, 'overwrite')).warnings).toEqual([]);
  expect(notesOf(sole.chat.id)[0].participantId).toBe(sole.seats[0]);

  const shared = await sharedName('The Doubled Sundial');
  const both = await exportOf(shared.chat.id);
  both.data.conversationAnnotations = both.data.conversationAnnotations.filter((note: any) => note.content === '3 old');
  delete both.data.conversationAnnotations[0].participantId;
  expect((await importIt(both, 'overwrite')).warnings).toEqual([]);
  expect(notesOf(shared.chat.id)).toEqual([expect.objectContaining({ participantId: null, content: '3 old' })]);
});

it('a note outlives its seat, and goes with its chat', async () => {
  const { chat, seats } = await sharedName('The Departed Metronome');
  await repos().chats.removeParticipant(chat.id, seats[0]);
  expect(notesOf(chat.id)).toEqual(expected(seats));
  await repos().chats.delete(chat.id);
  expect(notesOf(chat.id)).toEqual([]);
});
