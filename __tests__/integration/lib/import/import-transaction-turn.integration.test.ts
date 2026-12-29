/**
 * The transaction of an overwriting import holds the main connection's turn
 * from BEGIN to COMMIT (refactor 5.1, S3.P4). A job claimed while it is open
 * would be undone with it when the import fails, and claimed again while the
 * job child was already running it; and a second transaction opened meanwhile
 * was refused by SQLite, which failed an import or a job's results. It runs in
 * the apply chain too, because what a job writes after its results are saved
 * takes no turn.
 */

jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
jest.mock('@/lib/background-jobs/host/processor-host', () => ({
  sendToChild: jest.fn(() => true),
  notifyChild: jest.fn(),
}));
jest.mock('@/lib/services/dangerous-content/classifier-switch', () => ({ maybeSwitchAfterClassification: jest.fn() }));
jest.mock('@/lib/terminal/pty-manager', () => ({ ptyManager: { disposeChatSessions: jest.fn() } }));

import '../../../helpers/real-instance-mocks';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { priorityForLane } from '@/lib/background-jobs/job-lanes';
import { applyWritesUnsafe, dispatcherWake, handleChildJobResult, settlePostCommitWork } from '@/lib/background-jobs/host/job-dispatcher';
import { sendToChild } from '@/lib/background-jobs/host/processor-host';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { outsideConnectionTurn, withConnectionTurn } from '@/lib/database/connection-turn';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { getRepositories } from '@/lib/repositories/factory';
import { maybeSwitchAfterClassification } from '@/lib/services/dangerous-content/classifier-switch';

let instance: RealInstance;
const repos = () => getRepositories();
const options = { conflictStrategy: 'overwrite', includeMemories: false, includeRelatedEntities: false } as never;

beforeAll(async () => { instance = await startRealInstance('import-transaction-turn'); }, 240_000);
afterEach(() => {
  jest.restoreAllMocks();
  globalThis.__quilltapJobDispatcher = undefined;
});
afterAll(async () => { await instance?.stop(); });

/** A chat with one line, and an export of it. */
async function chatWithBundle(title: string) {
  const chat = await repos().chats.create({ title } as never);
  await repos().chats.addMessage(chat.id, {
    id: crypto.randomUUID(), type: 'message', role: 'USER', content: 'Wind the orrery.', attachments: [],
    createdAt: new Date().toISOString(),
  } as never);
  const file = await assembleExportFromStream((async function* () {
    const selection = { type: 'chats', scope: 'selected', selectedIds: [chat.id], includeMemories: false } as never;
    for await (const record of streamExportRecords(selection)) yield JSON.parse(JSON.stringify(record));
  })() as never);
  return { chat, file };
}

/** The dispatcher as it is while it is claiming and nothing runs in the child. */
function dispatcherRunning(): void {
  globalThis.__quilltapJobDispatcher = {
    pollTimer: null, stuckCheckTimer: null, wakeTimer: null, inFlight: new Map(), claiming: false, running: true,
    maxInFlight: 4, applyChain: Promise.resolve(), postCommitWork: new Set(), orphansReset: true,
  };
}

/** Let every promise chain that is ready to go on do so, without letting the event loop go. */
const drainMicrotasks = async () => { for (let i = 0; i < 200; i++) await Promise.resolve(); };

it.each([true, false])('a job claimed while an import is writing is claimed once (the import fails: %s)', async (fails) => {
  const { file } = await chatWithBundle('The Brass Orrery');
  getRawDatabase()!.exec('DELETE FROM background_jobs');
  const waiting = await repos().backgroundJobs.create({
    type: 'TITLE_UPDATE', status: 'PENDING', payload: { chatId: crypto.randomUUID() }, priority: priorityForLane('backfill'),
    attempts: 0, maxAttempts: 3, lastError: null, scheduledAt: new Date(Date.now() - 1_000).toISOString(),
    startedAt: null, completedAt: null,
  } as never);
  dispatcherRunning();
  jest.mocked(sendToChild).mockClear();

  const claimedInside: boolean[] = [];
  const jobs = repos().backgroundJobs;
  const claim = jobs.claimNextJob.bind(jobs);
  jest.spyOn(jobs, 'claimNextJob').mockImplementation(async () => {
    claimedInside.push(getRawDatabase()!.inTransaction);
    return claim();
  });
  const { chats } = repos();
  const create = chats.create.bind(chats);
  let wasOpen = false;
  jest.spyOn(chats, 'create').mockImplementation(async (...args) => {
    wasOpen = getRawDatabase()!.inTransaction;
    dispatcherWake();
    await drainMicrotasks();
    if (fails) throw new Error('database or disk is full');
    return create(...args);
  });

  const result = await executeImport(SINGLE_USER_ID, file, options);
  await new Promise((resolve) => setTimeout(resolve, 200));
  // The next poll of the queue.
  dispatcherWake();
  await new Promise((resolve) => setTimeout(resolve, 200));

  expect(wasOpen).toBe(true);
  expect(result.imported.chats).toBe(fails ? 0 : 1);
  const sent = jest.mocked(sendToChild).mock.calls.filter(([msg]) => msg.type === 'job' && msg.job.id === waiting.id);
  expect(sent).toHaveLength(1);
  expect(await repos().backgroundJobs.findById(waiting.id)).toMatchObject({ status: 'PROCESSING', attempts: 1 });
  expect(claimedInside.length).toBeGreaterThan(0);
  expect(claimedInside).not.toContain(true);
});

it('two imports that replace chats at the same time both land', async () => {
  const first = await chatWithBundle('The Clockwork Tea');
  const second = await chatWithBundle('The Tin Lighthouse');

  const results = await Promise.all([first, second].map(({ file }) => executeImport(SINGLE_USER_ID, file, options)));

  expect(results.map((result) => result.warnings)).toEqual([[], []]);
  expect(results.map((result) => result.imported.chats)).toEqual([1, 1]);
});

it('a job\'s results that arrive while an import is writing are saved', async () => {
  const { chat, file } = await chatWithBundle('The Velvet Barometer');
  const other = await repos().chats.create({ title: 'Elsewhere' } as never);
  const { chats } = repos();
  const create = chats.create.bind(chats);
  let applied: Promise<unknown> | undefined;
  jest.spyOn(chats, 'create').mockImplementation(async (...args) => {
    // They come from the child, so on no chain of the import's.
    applied = outsideConnectionTurn(() => applyWritesUnsafe(
      'job-1', [{ method: 'chats.update', args: [other.id, { title: 'from the job' }] }],
    )).then(() => 'saved', (error: Error) => error.message);
    await drainMicrotasks();
    return create(...args);
  });

  const result = await executeImport(SINGLE_USER_ID, file, options);

  expect(await applied).toBe('saved');
  expect(result.warnings).toEqual([]);
  expect((await repos().chats.findById(other.id))?.title).toBe('from the job');
  expect(await repos().chats.findById(chat.id)).toMatchObject({ title: 'The Velvet Barometer' });
});

it('what a job writes after its results are saved is not undone by an import that was waiting and then fails', async () => {
  const { chat, file } = await chatWithBundle('The Paper Zeppelin');
  const judged = await repos().chats.create({ title: 'Judged' } as never);
  const others: string[] = [];
  for (let i = 0; i < 60; i++) others.push((await repos().chats.create({ title: 'before' } as never)).id);
  dispatcherRunning();
  globalThis.__quilltapJobDispatcher!.running = false;
  // The job whose results arrive: it still holds its row, or nothing of it would be applied.
  const job = await repos().backgroundJobs.create({
    type: 'CHAT_DANGER_CLASSIFICATION', status: 'PROCESSING', payload: { chatId: judged.id }, priority: priorityForLane('backfill'),
    attempts: 1, maxAttempts: 3, lastError: null, scheduledAt: new Date().toISOString(),
    startedAt: new Date().toISOString(), completedAt: null,
  } as never);

  // The follow-up of a dangerous verdict, long enough to meet the import.
  const wroteInside: boolean[] = [];
  jest.mocked(maybeSwitchAfterClassification).mockImplementation(async () => {
    for (const id of others) {
      wroteInside.push(getRawDatabase()!.inTransaction);
      await repos().chats.update(id, { title: 'after' } as never);
    }
    return undefined as never;
  });
  const { chats } = repos();
  let importWaits = false;
  const assertCreatable = chats.assertCreatable.bind(chats);
  jest.spyOn(chats, 'assertCreatable').mockImplementation((row) => {
    importWaits = true;
    return assertCreatable(row);
  });
  jest.spyOn(chats, 'create').mockImplementation(async () => {
    await drainMicrotasks();
    throw new Error('database or disk is full');
  });

  // Something holds the connection; the job's results wait for it, and the import behind them.
  let letGo: () => void = () => {};
  const held = withConnectionTurn('main', 'other work', () => new Promise<void>((resolve) => { letGo = resolve; }));
  const saved = handleChildJobResult({
    type: 'job-result', jobId: job.id, ok: true, attempts: 1,
    writes: [{ method: 'chats.setDangerClassification', args: [judged.id, { isDangerousChat: true }, null] }],
  } as never);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const importing = executeImport(SINGLE_USER_ID, file, options);
  while (!importWaits) await new Promise((resolve) => setTimeout(resolve, 5));
  letGo();
  await Promise.all([held, saved]);
  const result = await importing;
  await settlePostCommitWork();

  expect(result.imported.chats).toBe(0);
  expect(wroteInside).toEqual(Array(others.length).fill(false));
  const titles = await Promise.all(others.map(async (id) => (await repos().chats.findById(id))?.title));
  expect(titles).toEqual(Array(others.length).fill('after'));
  expect((await repos().chats.findById(judged.id))?.isDangerousChat).toBe(true);
  expect((await repos().chats.findById(chat.id))?.title).toBe('The Paper Zeppelin');
});
