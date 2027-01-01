/**
 * An autonomous room that an import or a restore as new data brings in waits
 * to be started by hand. It used to arrive with its next run due, or with its
 * run under way, and the minute's tick set it going: a copy spent money by
 * itself. A replace restore keeps every schedule and ends only the run that
 * was under way. A real instance; no model is called.
 */

jest.unmock('@/lib/file-storage/character-vault-bridge');
// Turns are queued and counted here; no real job child runs them.
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));

import fs from 'fs';

import '../../../helpers/real-instance-mocks';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { handleAutonomousRoomScheduleTick, healWedgedRuns } from '@/lib/background-jobs/handlers/autonomous-room-schedule-tick';
import { createBackup } from '@/lib/backup/backup-service';
import { restore } from '@/lib/backup/restore/restore';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { getRepositories } from '@/lib/repositories/factory';
import { pauseAutonomousRoom, startAutonomousRoomManually } from '@/lib/services/chat-message/autonomous-room.service';

const MINUTE = 60_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
/** More than one batch of the replay door, so that it yields between them. */
const ROWS = 450;

const LIMITS = { budgetMaxTurns: 12, budgetMaxTokens: 90_000, scheduleCron: '0 4 * * *', scheduleFreshnessWindowMs: 7_200_000 };
/** Its appointed hour came a minute ago. */
const DUE = () => ({ ...LIMITS, runState: 'idle', scheduleNextRunAt: ago(MINUTE) });
/** In the middle of a run, and not touched for an hour. */
const RUNNING = () => ({
  ...LIMITS, runState: 'running', currentRunId: crypto.randomUUID(), runStartedAt: ago(90 * MINUTE),
  runTurnsConsumed: 5, runTokensConsumed: 4_000, runSpendUSD: 0.25, scheduleNextRunAt: new Date(Date.now() + 60 * MINUTE).toISOString(),
});
const AT_REST = {
  ...LIMITS, chatType: 'autonomous', runState: 'stopped', runStateMessage: 'arrival:stopped', scheduleNextRunAt: null,
  currentRunId: null, runStartedAt: null, runTurnsConsumed: 0, runTokensConsumed: 0, runSpendUSD: 0,
};
const arrivedStopped = (title: string) =>
  `The autonomous room "${title}" arrived stopped and will not run until you start it. Its schedule begins again then.`;

let instance: RealInstance | undefined;
const chats = () => getRepositories().chats;
const titled = async (title: string) => (await chats().findAll()).filter((chat) => chat.title === title);
const turnsOf = (chatId: string) =>
  (getRawDatabase()!
    .prepare(`SELECT COUNT(*) AS n FROM background_jobs WHERE type = 'AUTONOMOUS_ROOM_TURN' AND json_extract(payload, '$.chatId') = ?`)
    .get(chatId) as { n: number }).n;
const tick = () => handleAutonomousRoomScheduleTick({} as never);
const tickAndHeal = async () => { await tick(); await healWedgedRuns(); };
/** The fields of `expected` as the chat has them; an empty column reads as nothing at all. */
const fieldsOf = (chat: unknown, expected: object) =>
  Object.fromEntries(Object.keys(expected).map((key) => [key, (chat as Record<string, unknown>)[key] ?? null]));
const expectAtRest = (chat: unknown) => expect(fieldsOf(chat, AT_REST)).toEqual(AT_REST);
const aboutRooms = (warnings: string[]) => warnings.filter((warning) => warning.includes('autonomous room'));

async function makeRoom(title: string, state: object, lines = 0): Promise<string> {
  const { id } = await chats().create({ title, participants: [], chatType: 'autonomous' } as never, { createdAt: ago(600 * MINUTE) });
  for (let n = 0; n < lines; n++) {
    await chats().addMessage(id, {
      id: crypto.randomUUID(), type: 'message', role: 'ASSISTANT', content: `Line ${n}`, attachments: [], createdAt: ago((500 - n) * MINUTE),
    } as never);
  }
  await chats().update(id, { ...state, updatedAt: ago(60 * MINUTE) } as never);
  return id;
}
const exported = async (id: string): Promise<any> => assembleExportFromStream((async function* () {
  const selection = { type: 'chats', scope: 'selected', selectedIds: [id], includeMemories: false } as any;
  for await (const record of streamExportRecords(selection)) yield JSON.parse(JSON.stringify(record));
})() as any);
const bringIn = (file: unknown, conflictStrategy: string) =>
  executeImport(SINGLE_USER_ID, file as any, { conflictStrategy, includeMemories: false, includeRelatedEntities: false } as any);

async function restored(mode: 'replace' | 'new-account', meanwhile = async () => {}) {
  const { zipPath } = await createBackup(SINGLE_USER_ID);
  try {
    await meanwhile();
    return await restore(zipPath, { mode });
  } finally {
    fs.rmSync(zipPath, { force: true });
  }
}

/** Runs `bring` with the minute's tick falling due while the room's old lines are going in. */
async function withATickMeanwhile(bring: () => Promise<unknown>): Promise<void> {
  const landed = getRawDatabase()!.prepare(`SELECT COUNT(*) AS n FROM chat_messages WHERE qt_text(content) LIKE 'Line %'`);
  let ticked: Promise<void> | undefined;
  let watching = true;
  const everyTurn = () => {
    if (!watching) return;
    const { n } = landed.get() as { n: number };
    if (n > 0 && n < ROWS) ticked ??= tickAndHeal();
    setImmediate(everyTurn);
  };
  setImmediate(everyTurn);
  try {
    await bring();
  } finally {
    watching = false;
  }
  expect(ticked).toBeDefined();
  await ticked;
}

beforeAll(async () => { instance = await startRealInstance('arrived-room'); }, 240_000);
beforeEach(async () => {
  for (const chat of await chats().findAll()) await chats().delete(chat.id);
  getRawDatabase()!.exec('DELETE FROM background_jobs');
});
afterAll(async () => { await instance?.stop(); });

const STATES: Array<[string, () => object]> = [['whose run was due', DUE], ['that was running', RUNNING]];

describe.each(STATES)('a room %s', (_what, state) => {
  it.each(['skip', 'overwrite', 'duplicate'])('waits to be started after an import (%s)', async (strategy) => {
    const id = await makeRoom('The Night Ferry', state());
    const file = await exported(id);
    if (strategy === 'skip') await chats().delete(id);

    const result = await bringIn(file, strategy);

    expect(result).toMatchObject({ success: true, imported: { chats: 1 } });
    const title = strategy === 'duplicate' ? 'The Night Ferry (imported)' : 'The Night Ferry';
    const [arrived] = await titled(title);
    await tickAndHeal();
    expect(turnsOf(arrived.id)).toBe(0);
    expectAtRest(arrived);
    expectAtRest(await chats().findById(arrived.id));
    expect(aboutRooms(result.warnings)).toEqual([arrivedStopped(title)]);
  }, 120_000);

  it('waits to be started after Import as New Data', async () => {
    const id = await makeRoom('The Night Ferry', state());

    const summary = await restored('new-account', async () => { await chats().delete(id); });

    const [arrived] = await titled('The Night Ferry');
    await tickAndHeal();
    expect(turnsOf(arrived.id)).toBe(0);
    expectAtRest(arrived);
    expect(aboutRooms(summary.warnings)).toEqual([arrivedStopped('The Night Ferry')]);
  }, 240_000);
});

describe('the tick that falls due while the old lines go in', () => {
  it('starts nothing during an import', async () => {
    const id = await makeRoom('The Long Crossing', DUE(), ROWS);
    const file = await exported(id);
    await chats().delete(id);

    await withATickMeanwhile(() => bringIn(file, 'skip'));

    const [arrived] = await titled('The Long Crossing');
    expect(turnsOf(arrived.id)).toBe(0);
    expect(arrived.messageCount).toBe(ROWS);
    expectAtRest(arrived);
  }, 240_000);

  it('starts nothing during Import as New Data', async () => {
    const id = await makeRoom('The Long Crossing', DUE(), ROWS);

    await withATickMeanwhile(() => restored('new-account', async () => { await chats().delete(id); }));

    const [arrived] = await titled('The Long Crossing');
    expect(turnsOf(arrived.id)).toBe(0);
    expect(arrived.messageCount).toBe(ROWS);
    expectAtRest(arrived);
  }, 240_000);
});

it('arms its schedule again when it is started by hand', async () => {
  const id = await makeRoom('The Night Ferry', DUE());
  const file = await exported(id);
  await chats().delete(id);
  await bringIn(file, 'skip');
  const [arrived] = await titled('The Night Ferry');
  expect(arrived.scheduleNextRunAt ?? null).toBeNull();

  expect(await startAutonomousRoomManually(arrived.id, SINGLE_USER_ID)).toMatchObject({ ok: true });
  expect(turnsOf(arrived.id)).toBe(1);
  await pauseAutonomousRoom(arrived.id);

  const next = (await chats().findById(arrived.id))!.scheduleNextRunAt;
  expect(Date.parse(next!)).toBeGreaterThan(Date.now());
}, 120_000);

it('a replace keeps every schedule, and ends only the run that was under way', async () => {
  const due = DUE();
  const running = RUNNING();
  const paused = { ...RUNNING(), runState: 'paused', runStateMessage: 'manual:paused', runPausedAt: ago(70 * MINUTE) };
  const dueId = await makeRoom('The Due Room', due);
  const runningId = await makeRoom('The Busy Room', running);
  const pausedId = await makeRoom('The Paused Room', paused);

  const summary = await restored('replace');

  expect(await chats().findById(dueId)).toMatchObject(due);
  expect(await chats().findById(pausedId)).toMatchObject(paused);
  const ended = { ...AT_REST, runState: 'idle', runStateMessage: null, scheduleNextRunAt: running.scheduleNextRunAt };
  expect(fieldsOf(await chats().findById(runningId), ended)).toEqual(ended);
  expect(await healWedgedRuns()).toBe(0);
  expect(turnsOf(runningId)).toBe(0);
  expect(aboutRooms(summary.warnings)).toEqual([
    'The autonomous room "The Busy Room" was in the middle of a run when the backup was made. That run has ended, and the room is idle. Its schedule is as it was.',
  ]);
}, 240_000);
