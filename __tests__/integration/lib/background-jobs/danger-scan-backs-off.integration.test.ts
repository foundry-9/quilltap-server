/**
 * A chat whose danger classification keeps failing is asked about less and less
 * often (S12.P7). A failed check stores nothing on the chat, so the ten-minute
 * scan queued three calls for it every time, 432 a day, for as long as the
 * summary classifier was on.
 *
 * Real SQLite, the real scan, queue, claim rules, handler and gatekeeper; a fake
 * clock, and a provider that fails or answers as told.
 */

jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
}));
jest.mock('@/lib/plugins/ensure-loaded', () => ({ ensurePluginsLoaded: jest.fn() }));
jest.mock('@/lib/plugins/moderation-provider-registry', () => ({
  moderationProviderRegistry: { isInitialized: () => true, getAllProviders: () => [] },
}));

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';

import { startRealInstance, type RealInstance } from '@/__tests__/helpers/real-instance';
import { claimRules } from '@/lib/background-jobs/claim-rules';
import { handleChatDangerClassification } from '@/lib/background-jobs/handlers/chat-danger-classification';
import { runScheduledDangerScan } from '@/lib/background-jobs/scheduled-danger-scan';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { defaultInstanceSettings, getInstanceSettings } from '@/lib/instance-settings';
import { createLLMProvider } from '@/lib/llm';
import { getRepositories } from '@/lib/repositories/factory';
import { triggerChatDangerClassification } from '@/lib/services/chat-message/memory-trigger.service';
import { handleReclassifyDanger } from '@/server/routes/v1/chats/[id]/actions/danger-classification';

const TYPE = 'CHAT_DANGER_CLASSIFICATION' as const;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.parse('2026-05-14T07:00:00.000Z');
const REAL_TIMERS = [
  'nextTick', 'setImmediate', 'setTimeout', 'setInterval', 'queueMicrotask', 'clearTimeout',
  'clearInterval', 'clearImmediate', 'performance', 'hrtime',
] as const;

let instance: RealInstance;
let profile: { id: string };
const db = () => getRawDatabase()!;
const repos = () => getRepositories();
const sendMessage = jest.fn();

const CLEAR = { content: '{"isDangerous": false, "score": 0.1, "categories": []}', finishReason: 'stop' };
const down = () => sendMessage.mockImplementation(async () => { throw new Error('401 Incorrect API key'); });
const up = () => sendMessage.mockImplementation(async () => CLEAR);

beforeAll(async () => {
  instance = await startRealInstance('qt-danger-scan-backs-off', { template: true });
  const key = await repos().connections.createApiKey({ provider: 'OPENAI', label: 'Test', key_value: 'sk-test', isActive: true } as never);
  profile = await repos().connections.create({
    name: 'Cheap', provider: 'OPENAI', modelName: 'gpt-4o-mini', apiKeyId: key.id, isDefault: true, isCheap: true, parameters: {}, tags: [],
  } as never);
}, 240_000);
afterAll(async () => { await instance?.stop(); });

beforeEach(() => {
  jest.useFakeTimers({ now: START, doNotFake: [...REAL_TIMERS] });
  db().exec('DELETE FROM background_jobs; DELETE FROM chats;');
  sendMessage.mockReset();
  jest.mocked(createLLMProvider).mockResolvedValue({ sendMessage } as never);
  const settings = defaultInstanceSettings();
  jest.mocked(getInstanceSettings).mockResolvedValue({
    ...settings,
    conciergeSettings: {
      ...settings.conciergeSettings, enabled: true,
      preScreen: { ...settings.conciergeSettings.preScreen, summaryClassification: true },
    },
  } as never);
});
afterEach(() => { jest.useRealTimers(); });

/** A chat to classify, each with a scenario of its own, so that no answer is remembered for another. */
async function newChat(patch: object = {}): Promise<string> {
  const chat = await repos().chats.create({
    title: 'The lighthouse', participants: [], tags: [], contextSummary: null, scenarioText: `A lamp is lit. ${randomUUID()}`, messageCount: 1, ...patch,
  } as never);
  return chat.id;
}

const jobsOf = (chatId: string, status?: string) => db().prepare(
  `SELECT status, attempts, lastError FROM background_jobs WHERE type = ? AND json_extract(payload, '$.chatId') = ?${status ? ' AND status = ?' : ''}`,
).all(...[TYPE, chatId, ...(status ? [status] : [])]) as Array<{ status: string; attempts: number; lastError: string | null }>;

/** Run every job that is due, as the dispatcher would. A chat that is summarized first never gets its summary. */
async function runDueJobs(): Promise<void> {
  for (;;) {
    const job = await repos().backgroundJobs.claimNextJob(claimRules([TYPE, 'CONTEXT_SUMMARY'], [], () => undefined));
    if (!job) return;
    const run = job.type === TYPE ? handleChatDangerClassification(job) : Promise.reject(new Error('The summary timed out'));
    await run.then(
      () => repos().backgroundJobs.markCompleted(job.id, job.attempts),
      (error: Error) => repos().backgroundJobs.markFailed(job.id, error.message, job.attempts),
    );
  }
}

let elapsed = 0;
beforeEach(() => { elapsed = 0; });
/** Let time pass: jobs run each minute, and the scan every ten. Answers the calls made. */
async function pass(time: number): Promise<number> {
  const before = sendMessage.mock.calls.length;
  for (const end = elapsed + time; elapsed < end; elapsed += MINUTE) {
    jest.setSystemTime(START + elapsed);
    if (elapsed % (10 * MINUTE) === 0) await runScheduledDangerScan();
    await runDueJobs();
  }
  return sendMessage.mock.calls.length - before;
}

const everyChat = async (chatIds: string[]) => (await Promise.all(chatIds.map(id => repos().chats.findById(id)))).map(c => c!.isDangerousChat ?? null);

it('asks about a chat that can never be classified eight times in a day, then once a day', async () => {
  down();
  const chatId = await newChat();

  const calls = await pass(24 * HOUR);
  // Three attempts at each of 0:00, 0:20, 0:50, 1:40, 3:10, 6:00, 11:30 and 22:20.
  expect(calls).toBe(24);
  expect(jobsOf(chatId, 'DEAD')).toHaveLength(8);
  expect(await everyChat([chatId])).toEqual([null]);

  // The eighth waits 21 hours and 20 minutes, every later one 24.
  const next = await pass(6 * 24 * HOUR);
  expect(next / 3).toBeGreaterThanOrEqual(5);
  expect(next / 3).toBeLessThanOrEqual(6);
}, 120_000);

it('starts the count again after a classification that worked, also when that job\'s row is gone', async () => {
  down();
  const chatId = await newChat();
  await pass(4 * HOUR);
  expect(jobsOf(chatId, 'DEAD').length).toBeGreaterThan(3);

  up();
  await pass(4 * HOUR);
  expect(await everyChat([chatId])).toEqual([false]);

  // Completed rows are removed after a week, dead ones after a month.
  db().prepare("DELETE FROM background_jobs WHERE status = 'COMPLETED'").run();
  down();
  await repos().chats.update(chatId, { messageCount: 5 });
  const before = jobsOf(chatId, 'DEAD').length;
  expect(await pass(20 * MINUTE)).toBe(3);
  expect(await repos().backgroundJobs.findDangerClassificationRecords()).toEqual([
    expect.objectContaining({ chatId, failures: 1, queued: false }),
  ]);
  expect(jobsOf(chatId, 'DEAD')).toHaveLength(before + 1);
}, 120_000);

it('tries one chat at a time while the classifier is down, another each time, and all of them once it answers', async () => {
  down();
  const chatIds = await Promise.all(Array.from({ length: 30 }, () => newChat()));
  expect(await pass(10 * MINUTE)).toBe(90);

  // Two hours: nobody is due at the first scan, then eleven scans of one chat each, none twice.
  expect(await pass(2 * HOUR)).toBe(33);
  expect(chatIds.filter(id => jobsOf(id).length === 2)).toHaveLength(11);

  up();
  await pass(HOUR);
  expect(await everyChat(chatIds.filter(id => jobsOf(id, 'DEAD').length === 1))).toEqual(Array(19).fill(false));
}, 120_000);

it('leaves the healthy chats alone when a few chats can never be read', async () => {
  const cursed = await Promise.all(Array.from({ length: 3 }, () => newChat({ scenarioText: `A cursed book. ${randomUUID()}` })));
  const healthy = await Promise.all(Array.from({ length: 12 }, () => newChat()));
  sendMessage.mockImplementation(async ({ messages }: { messages: Array<{ content: string }> }) =>
    (messages[1].content.includes('cursed') ? { content: '', finishReason: 'content_filter' } : CLEAR));

  await pass(20 * MINUTE);

  expect(await everyChat(healthy)).toEqual(Array(12).fill(false));
  expect(await everyChat(cursed)).toEqual([null, null, null]);
});

it('reads a chat at once after a turn and on reclassify-danger, however long the scan would wait', async () => {
  down();
  const chatId = await newChat({
    participants: [{
      id: randomUUID(), type: 'CHARACTER', characterId: randomUUID(), controlledBy: 'llm', connectionProfileId: profile.id,
      displayOrder: 0, createdAt: new Date(START).toISOString(), updatedAt: new Date(START).toISOString(),
    }],
  });
  await pass(4 * HOUR);
  expect(await pass(10 * MINUTE)).toBe(0);

  const chat = (await repos().chats.findById(chatId))!;
  await triggerChatDangerClassification(repos(), { chatId, userId: 'user-1', connectionProfile: profile, chatSettings: {} } as never);
  expect(await pass(MINUTE)).toBe(1);
  await pass(9 * MINUTE);

  up();
  const response = await handleReclassifyDanger(chatId, chat, { repos: repos() } as never);
  expect(response.status).toBe(200);
  expect(await pass(MINUTE)).toBe(1);
  expect(await everyChat([chatId])).toEqual([false]);
});

it('counts neither a job given up for a newer request nor a cancelled one, and leaves a job that waits to its attempts', async () => {
  down();
  const chatId = await newChat();
  await pass(MINUTE);
  expect(jobsOf(chatId, 'FAILED')).toHaveLength(1);

  // The scan meets a job that waits for its second attempt.
  await runScheduledDangerScan();
  expect(jobsOf(chatId)).toHaveLength(1);

  // A turn's request takes its place, and that one is cancelled.
  await triggerChatDangerClassification(repos(), { chatId, userId: 'user-1', connectionProfile: profile, chatSettings: {} } as never);
  await pass(MINUTE);
  const waiting = db().prepare("SELECT id FROM background_jobs WHERE status = 'FAILED'").pluck().get() as string;
  await repos().backgroundJobs.cancel(waiting);
  expect(jobsOf(chatId, 'DEAD')).toHaveLength(2);

  expect(await repos().backgroundJobs.findDangerClassificationRecords()).toEqual([
    expect.objectContaining({ chatId, queued: false, failures: 0, lastFailedAt: null, lastVerdictAt: null }),
  ]);
});

it('goes on with the other chats when a long chat cannot be summarized while the classifier is down', async () => {
  down();
  const failing = await Promise.all(Array.from({ length: 12 }, () => newChat()));
  const long = await newChat({ scenarioText: null, messageCount: 80 });
  await pass(2 * HOUR);
  expect(jobsOf(long)).toEqual([]);
  expect(failing.every(id => jobsOf(id, 'DEAD').length >= 1)).toBe(true);

  up();
  const healthy = await newChat();
  await pass(10 * MINUTE);
  expect(await everyChat([healthy])).toEqual([false]);
  await pass(50 * MINUTE);
  expect(await everyChat(failing)).toEqual(Array(12).fill(false));
}, 120_000);

it('is not told that the classifier works by a chat with nothing to read', async () => {
  down();
  await Promise.all(Array.from({ length: 30 }, () => newChat()));
  await newChat({ scenarioText: null, messageCount: 0 });
  await pass(10 * MINUTE);

  expect(await pass(2 * HOUR)).toBe(33);
}, 120_000);

it('lets the chats that can never be read take turns', async () => {
  down();
  const chatIds = await Promise.all(Array.from({ length: 10 }, () => newChat()));
  await pass(10 * MINUTE);
  const turns: string[] = [];
  let seen = new Map(chatIds.map(id => [id, jobsOf(id).length]));
  for (let scan = 0; scan < 60; scan++) {
    await pass(10 * MINUTE);
    const now = new Map(chatIds.map(id => [id, jobsOf(id).length]));
    turns.push(...chatIds.filter(id => now.get(id)! > seen.get(id)!));
    seen = now;
  }
  // Everyone has had one turn before anyone has a second.
  expect(new Set(turns.slice(0, 10)).size).toBe(10);
  expect(turns.some((id, i) => id === turns[i + 1])).toBe(false);
}, 120_000);

it('passes the turn on from a chat with failures that has nothing to read any more', async () => {
  down();
  const emptied = await newChat();
  const others = await Promise.all(Array.from({ length: 11 }, () => newChat()));
  await pass(20 * MINUTE);
  // It keeps its failures, and every job for it completes without a verdict.
  await repos().chats.update(emptied, { scenarioText: null, messageCount: 0 });
  expect((await repos().chats.findById(emptied))!.scenarioText ?? null).toBeNull();

  up();
  await pass(HOUR);
  expect(await everyChat(others)).toEqual(Array(11).fill(false));
}, 60_000);

it('does not wait for a failure whose time is in the future', async () => {
  down();
  const chatId = await newChat();
  await pass(10 * MINUTE);
  const ahead = new Date(START + 30 * 24 * HOUR).toISOString();
  db().prepare("UPDATE background_jobs SET completedAt = ? WHERE status = 'DEAD'").run(ahead);

  expect(await pass(10 * MINUTE)).toBe(3);
  // Its next failure has the right time, and the chat waits again.
  expect(await pass(10 * MINUTE)).toBe(0);
  expect(await repos().backgroundJobs.findDangerClassificationRecords()).toEqual([
    expect.objectContaining({ chatId, failures: 1 }),
  ]);
}, 60_000);

it('fails the scan, and queues nothing, when the record of failures cannot be read', async () => {
  down();
  const chatId = await newChat();
  const mend = instance.breakTable('background_jobs');
  try {
    await expect(runScheduledDangerScan()).rejects.toThrow();
  } finally {
    mend();
  }
  expect(jobsOf(chatId)).toEqual([]);
});

it('reads the record of thousands of chats in one statement, a row for each', async () => {
  const at = new Date(START).toISOString();
  const chat = (await repos().chats.findById(await newChat()))!;
  const chatIds = Array.from({ length: 5_000 }, () => randomUUID());
  const columns = (db().prepare('SELECT name FROM pragma_table_info(\'chats\')').pluck().all() as string[]).map(c => `"${c}"`);
  const copy = db().prepare(`INSERT INTO chats (${columns.join(', ')}) SELECT ${columns.map(c => (c === '"id"' ? '?' : c)).join(', ')} FROM chats WHERE id = ?`);
  const add = db().prepare(`INSERT INTO background_jobs (id, userId, type, status, payload, attempts, maxAttempts, scheduledAt, completedAt, createdAt, updatedAt)
    VALUES (?, 'user', ?, 'DEAD', ?, 3, 3, ?, ?, ?, ?)`);
  db().transaction(() => {
    for (const id of chatIds) {
      copy.run(id, chat.id);
      for (let i = 0; i < 8; i++) add.run(randomUUID(), TYPE, JSON.stringify({ chatId: id }), at, at, at, at);
    }
  })();

  const records = await repos().backgroundJobs.findDangerClassificationRecords();

  expect(records).toHaveLength(5_000);
  expect(records.every(r => r.failures === 8)).toBe(true);
}, 60_000);
