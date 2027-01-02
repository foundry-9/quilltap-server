/**
 * A chat that a person returns to Moderated ends its own unfinished danger
 * checks (S4.P36, #1665). One still running stored its verdict when it ended
 * and moved the chat to Unmoderated again.
 *
 * Real SQLite, the real flip, scan, handler and dispatcher. The fork is a
 * stand-in: the handler runs here as it does in the child, its writes are
 * buffered, and they go to the dispatcher as the child's result.
 */

jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
jest.mock('@/lib/background-jobs/host/processor-host', () => ({
  sendToChild: jest.fn(() => true),
  notifyChild: jest.fn(),
}));
jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
}));
jest.mock('@/lib/plugins/ensure-loaded', () => ({ ensurePluginsLoaded: jest.fn() }));
jest.mock('@/lib/plugins/moderation-provider-registry', () => ({
  moderationProviderRegistry: { isInitialized: () => true, getAllProviders: () => [] },
}));

import '../../../helpers/real-instance-mocks';

import { startRealInstance, type RealInstance } from '@/__tests__/helpers/real-instance';
import { flushPendingWrites, getChildRepositoriesProxy, runWithJobScope } from '@/lib/background-jobs/child/child-repositories-proxy';
import { claimRules } from '@/lib/background-jobs/claim-rules';
import { handleChatDangerClassification } from '@/lib/background-jobs/handlers/chat-danger-classification';
import { handleChildJobResult, settlePostCommitWork, stopDispatcher } from '@/lib/background-jobs/host/job-dispatcher';
import type { ChildWritePayload } from '@/lib/background-jobs/ipc-types';
import { enqueueChatDangerClassification, enqueueTitleUpdate } from '@/lib/background-jobs/queue-service';
import { runScheduledDangerScan } from '@/lib/background-jobs/scheduled-danger-scan';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { outsideConnectionTurn } from '@/lib/database/connection-turn';
import { defaultInstanceSettings, getInstanceSettings } from '@/lib/instance-settings';
import { createLLMProvider } from '@/lib/llm';
import { getRepositories, provideChildRepositories, _resetRepositoriesForTesting } from '@/lib/repositories/factory';
import type { BackgroundJob } from '@/lib/schemas/types';
import { applyConciergeFlip } from '@/lib/services/dangerous-content/manual-flip';

const TYPE = 'CHAT_DANGER_CLASSIFICATION';
let instance: RealInstance;
let connectionProfileId: string;
let chatId: string;
const db = () => getRawDatabase()!;
const chats = () => getRepositories().chats;
const jobs = () => getRepositories().backgroundJobs;
const sendMessage = jest.fn();

beforeAll(async () => {
  provideChildRepositories(getChildRepositoriesProxy);
  instance = await startRealInstance('qt-return-ends-checks', { template: true });
  const connections = getRepositories().connections;
  const key = await connections.createApiKey({ provider: 'OPENAI', label: 'Test', key_value: 'sk-test', isActive: true } as never);
  connectionProfileId = (await connections.create({
    name: 'Cheap', provider: 'OPENAI', modelName: 'gpt-4o-mini', apiKeyId: key.id, isDefault: true, isCheap: true, parameters: {}, tags: [],
  } as never)).id;
}, 240_000);
afterAll(async () => { await instance?.stop(); });

const newChat = async () => (await chats().create({
  title: 'The lighthouse', participants: [], tags: [], contextSummary: null, scenarioText: `A duel at dawn. ${Math.random()}`, messageCount: 1,
} as never)).id;

beforeEach(async () => {
  sendMessage.mockReset().mockResolvedValue({
    content: '{"isDangerous": true, "score": 0.9, "categories": [{"category": "violence", "score": 0.9}]}', finishReason: 'stop',
  });
  jest.mocked(createLLMProvider).mockResolvedValue({ sendMessage } as never);
  const settings = defaultInstanceSettings();
  jest.mocked(getInstanceSettings).mockResolvedValue({
    ...settings,
    conciergeSettings: {
      ...settings.conciergeSettings, enabled: true,
      preScreen: { ...settings.conciergeSettings.preScreen, summaryClassification: true },
    },
  } as never);
  db().exec('DELETE FROM background_jobs; DELETE FROM chats;');
  chatId = await newChat();
});
afterEach(async () => {
  stopDispatcher();
  await settlePostCommitWork();
  jest.restoreAllMocks();
  globalThis.__quilltapJobDispatcher = undefined;
});

function asChild(on: boolean): void {
  if (on) process.env.QUILLTAP_JOB_CHILD = '1';
  else delete process.env.QUILLTAP_JOB_CHILD;
  _resetRepositoriesForTesting();
}

const queueCheck = (id = chatId) => enqueueChatDangerClassification({ chatId: id, connectionProfileId });

/** Claim the next check, as the dispatcher does before it sends it to the child. */
async function claimCheck(): Promise<BackgroundJob> {
  const job = (await jobs().claimNextJob(claimRules([TYPE], [], () => undefined)))!;
  const state = globalThis.__quilltapJobDispatcher;
  if (state) state.inFlight.set(job.id, job);
  else {
    globalThis.__quilltapJobDispatcher = {
      pollTimer: null, stuckCheckTimer: null, wakeTimer: null, inFlight: new Map([[job.id, job]]),
      claiming: false, running: false, maxInFlight: 4, applyChain: Promise.resolve(), postCommitWork: new Set(), orphansReset: true,
    };
  }
  return job;
}

/** Run a claimed check to its end in the child's stead, and do `meanwhile` in the server while the classifier is thinking. */
async function writesOfCheck(job: BackgroundJob, meanwhile: () => Promise<unknown> = async () => undefined): Promise<ChildWritePayload[]> {
  let answer!: () => void;
  const answered = new Promise<void>(resolve => { answer = resolve; });
  let ask!: () => void;
  const asked = new Promise<void>(resolve => { ask = resolve; });
  const reply = sendMessage.getMockImplementation()!;
  sendMessage.mockImplementationOnce(async (...args) => { ask(); await answered; return reply(...args); });
  asChild(true);
  try {
    const running = runWithJobScope(job.id, async () => {
      await handleChatDangerClassification(job);
      return flushPendingWrites();
    });
    await Promise.race([asked, running]);
    asChild(false);
    await meanwhile();
    asChild(true);
    answer();
    return structuredClone(await running);
  } finally {
    asChild(false);
  }
}

async function endCheck(job: BackgroundJob, writes: ChildWritePayload[]): Promise<void> {
  await handleChildJobResult({ type: 'job-result', jobId: job.id, ok: true, attempts: job.attempts, writes });
  await settlePostCommitWork();
}

const flip = async (to: 'moderated' | 'unmoderated' | 'locked', id = chatId) => applyConciergeFlip(id, to, (await chats().findById(id))!);
const checksOf = (id: string) => db()
  .prepare(`SELECT status FROM background_jobs WHERE type = '${TYPE}' AND json_extract(payload, '$.chatId') = ? ORDER BY createdAt`).pluck().all(id);
/** What the chat's history holds: the Concierge's notes, and the event a check leaves. */
const history = async () => (await chats().getMessages(chatId)).map(m => m.type);

const MODERATED_AFRESH = {
  conciergeMode: 'moderated', conciergeModeSetBy: null, conciergeModeReason: null,
  isDangerousChat: 0, dangerScore: null, dangerCategories: '[]', dangerClassifiedAt: null, dangerClassifiedAtMessageCount: null,
};
/** The chat's Concierge columns as the database holds them. */
const stored = () => db().prepare(`SELECT ${Object.keys(MODERATED_AFRESH).join(', ')} FROM chats WHERE id = ?`).get(chatId);
const MOVED = { conciergeMode: 'unmoderated', conciergeModeSetBy: 'concierge', conciergeModeReason: 'classifier', isDangerousChat: true };

it('moves the chat on a dangerous verdict, when nobody interferes', async () => {
  await queueCheck();
  const job = await claimCheck();
  await endCheck(job, await writesOfCheck(job));
  expect(await chats().findById(chatId)).toMatchObject(MOVED);
  expect(checksOf(chatId)).toEqual(['COMPLETED']);
});

describe('a check that is running when the chat is returned to Moderated', () => {
  it.each(['unmoderated', 'locked'] as const)('applies nothing when it ends (from %s)', async from => {
    await queueCheck();
    const job = await claimCheck();
    const writes = await writesOfCheck(job, async () => {
      await flip(from);
      await flip('moderated');
    });
    // The check did find danger, and sent it.
    expect(writes.map(w => w.method)).toContain('chats.setDangerClassification');

    await endCheck(job, writes);

    expect(stored()).toEqual(MODERATED_AFRESH);
    // The person's own two changes are announced, and nothing else is there.
    expect(await history()).toEqual(['message', 'message']);
    expect(checksOf(chatId)).toEqual([]);

    // The next sweep finds no verdict to act on, and does not read the chat again by itself.
    await runScheduledDangerScan();
    expect((await chats().findById(chatId))?.conciergeMode).toBe('moderated');
    expect(checksOf(chatId)).toEqual([]);
  });

  it('applies nothing either when the chat is returned while its verdict is being saved', async () => {
    await queueCheck();
    const job = await claimCheck();
    const writes = await writesOfCheck(job, () => flip('unmoderated'));
    const repository = chats();
    const store = repository.setDangerClassification.bind(repository);
    let returned: Promise<unknown> | undefined;
    jest.spyOn(repository, 'setDangerClassification').mockImplementation(async (...args) => {
      // The job is completed by now and its verdict is still to be written.
      returned = outsideConnectionTurn(() => flip('moderated'));
      // Long enough for the return to get as far as it can.
      for (let i = 0; i < 500; i++) await Promise.resolve();
      return store(...args);
    });

    await endCheck(job, writes);
    await returned;

    expect(returned).toBeDefined();
    expect(stored()).toEqual(MODERATED_AFRESH);
    await runScheduledDangerScan();
    expect((await chats().findById(chatId))?.conciergeMode).toBe('moderated');
  });
});

it.each(['PENDING', 'FAILED', 'PAUSED', 'HELD'])('ends a check that waits (%s)', async status => {
  const { jobId } = await queueCheck();
  db().prepare('UPDATE background_jobs SET status = ? WHERE id = ?').run(status, jobId);
  await flip('unmoderated');
  await flip('moderated');
  expect(checksOf(chatId)).toEqual([]);
  expect(stored()).toEqual(MODERATED_AFRESH);
});

it("leaves another chat's checks, the chat's other jobs and its finished checks", async () => {
  await queueCheck();
  const finished = await claimCheck();
  await jobs().markCompleted(finished.id, finished.attempts);
  await queueCheck();
  await enqueueTitleUpdate({ chatId, connectionProfileId, currentInterchange: 3 });
  const other = await newChat();
  await queueCheck(other);
  db().prepare(`UPDATE background_jobs SET priority = 900 WHERE json_extract(payload, '$.chatId') = ?`).run(other);
  const running = await claimCheck();
  expect(running.payload).toMatchObject({ chatId: other });
  await flip('unmoderated');

  const writes = await writesOfCheck(running, () => flip('moderated'));
  await endCheck(running, writes);

  expect(checksOf(chatId)).toEqual(['COMPLETED']);
  expect(db().prepare("SELECT status FROM background_jobs WHERE type = 'TITLE_UPDATE'").pluck().all()).toEqual(['PENDING']);
  expect(await chats().findById(other)).toMatchObject(MOVED);
});

it.each([['moderated', 'unmoderated'], ['moderated', 'locked'], ['unmoderated', 'locked'], ['locked', 'unmoderated']] as const)(
  'ends nothing when the chat goes from %s to %s', async (from, to) => {
    await flip(from);
    await queueCheck();
    await flip(to);
    expect(checksOf(chatId)).toEqual(['PENDING']);
  });

it('changes nothing when the checks cannot be ended', async () => {
  await flip('unmoderated');
  await queueCheck();
  db().exec("CREATE TRIGGER refuse_it BEFORE DELETE ON background_jobs BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END");
  try {
    await expect(flip('moderated')).rejects.toThrow('disk I/O error');
  } finally {
    db().exec('DROP TRIGGER refuse_it');
  }
  expect((await chats().findById(chatId))?.conciergeMode).toBe('unmoderated');
  expect(checksOf(chatId)).toEqual(['PENDING']);
});

it('lets a check that is asked for afterwards judge the chat', async () => {
  await queueCheck();
  const old = await claimCheck();
  const late = await writesOfCheck(old, async () => {
    await flip('unmoderated');
    await flip('moderated');
  });
  expect((await queueCheck()).isNew).toBe(true);
  await endCheck(old, late);
  expect((await chats().findById(chatId))?.conciergeMode).toBe('moderated');

  const next = await claimCheck();
  await endCheck(next, await writesOfCheck(next));
  expect(await chats().findById(chatId)).toMatchObject(MOVED);
});

it('is swept again once a later check has judged it safe and it has new messages', async () => {
  await flip('unmoderated');
  await flip('moderated');
  await chats().update(chatId, { messageCount: 9 });
  await runScheduledDangerScan();
  expect(checksOf(chatId)).toEqual([]);

  await chats().update(chatId, { dangerClassifiedAtMessageCount: 5 });
  await runScheduledDangerScan();
  expect(checksOf(chatId)).toEqual(['PENDING']);
});
