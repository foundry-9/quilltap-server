/**
 * What a job paid for is recorded, however the job ends (L062, L072).
 *
 * A job's writes wait in the child until the handler returns, and are dropped
 * when it throws. A model call that was logged and counted on the way was
 * dropped with them, so a provider that timed out three times showed no call
 * and no spend, and an embedding that failed for good was never marked as
 * failed. Those writes (`SPECIAL_WRITES`, `travelsAtOnce`) are sent as they are
 * made and applied outside every batch.
 *
 * Real SQLite, the real child entry, processor host and dispatcher. Only the
 * fork is a stand-in: both sides run in this process, and each message is
 * cloned and delivered in a turn of its own, in the order it was sent.
 */

// --- Mocks (hoisted). A copy of __tests__/helpers/real-instance-mocks.ts with
// a logger that also takes the job child's transport, and with the real LLM
// logging service.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: jest.requireActual(`${process.cwd()}/node_modules/better-sqlite3`),
}));
jest.unmock('@/lib/database/manager');
jest.unmock('@/lib/repositories/factory');
jest.unmock('@/lib/plugins/provider-validation');
jest.unmock('@/lib/services/llm-logging.service');
jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    trace: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger(), installChildLoggerTransport: jest.fn() };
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

jest.mock('child_process', () => ({
  ...jest.requireActual('child_process'),
  fork: () => mockFork(),
}));
// Which process a piece of work runs in follows the work, not the environment.
jest.mock('@/lib/process/runtime', () => {
  const { AsyncLocalStorage } = require('node:async_hooks');
  const side = new AsyncLocalStorage();
  return {
    ...jest.requireActual('@/lib/process/runtime'),
    side,
    isJobChild: () => side.getStore() === 'child',
    hasParentChannel: () => side.getStore() === 'child',
    isJobChildWithParent: () => side.getStore() === 'child',
  };
});
jest.mock('@/lib/process/event-loop-delay', () => ({
  ...jest.requireActual('@/lib/process/event-loop-delay'),
  startHeldLoopReports: jest.fn(),
}));
jest.mock('@/lib/background-jobs/child/plugin-readiness', () => ({
  startPluginInitialization: jest.fn(),
  reloadPluginsBehindGate: jest.fn(),
  whenPluginsReady: jest.fn(async () => undefined),
}));
jest.mock('@/lib/background-jobs/child/crash-containment', () => ({ installChildCrashContainment: jest.fn() }));
jest.mock('@/lib/background-jobs/handlers/child-handlers', () => ({ getHandler: () => mockHandler }));
jest.mock('@/lib/services/cost-estimation.service', () => ({
  ...jest.requireActual('@/lib/services/cost-estimation.service'),
  estimateCallCost: jest.fn(async () => ({ cost: 0.25, source: 'registry' })),
}));
// No provider plugin is loaded to say that this one needs no key.
jest.mock('@/lib/embedding/profile-key', () => ({ embeddingProfileLacksKey: jest.fn(async () => false) }));
jest.mock('@/lib/embedding/embedding-service', () => ({
  ...jest.requireActual('@/lib/embedding/embedding-service'),
  generateEmbeddingForUser: jest.fn(),
}));

import { EventEmitter } from 'events';

import { startRealInstance, type RealInstance } from '@/__tests__/helpers/real-instance';
import { getChildRepositoriesProxy } from '@/lib/background-jobs/child/child-repositories-proxy';
import { priorityForLane } from '@/lib/background-jobs/job-lanes';
import { settlePostCommitWork } from '@/lib/background-jobs/host/job-dispatcher';
import { ensureProcessorRunning, stopProcessor } from '@/lib/background-jobs/host/processor-host';
import { handleEmbeddingGenerate } from '@/lib/background-jobs/handlers/embedding-generate';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawLLMLogsDatabase } from '@/lib/database/backends/sqlite/llm-logs-client';
import { generateEmbeddingForUser } from '@/lib/embedding/embedding-service';
import * as runtime from '@/lib/process/runtime';
import { getRepositories } from '@/lib/repositories/factory';
import type { BackgroundJob } from '@/lib/schemas/types';
import { logLLMCall } from '@/lib/services/llm-logging.service';
import { recordModerationRefusal } from '@/lib/services/dangerous-content/refusal-ledger';
import { reconcileEmbeddingDimensions } from '@/lib/startup/reconcile-embedding-dimensions';
// By its path: the Jest configs map the `@/` name to the factory.
import { _resetCachedRepositoriesForTesting, provideRepositoryBuilder } from '../../../../lib/repositories/locator';

const side = (runtime as unknown as { side: { run<T>(where: 'parent' | 'child', work: () => T): T } }).side;

/** The handler under test, run by the child entry for every job. */
let mockHandler: (job: BackgroundJob) => Promise<void>;
/** The child entry's listener for messages from the parent. */
let childHears: (message: unknown) => void;
type FakeChild = EventEmitter & { killed: boolean; send: (message: unknown) => boolean; kill: () => boolean };
let child: FakeChild | null = null;

function goAway(code: number | null, signal: string | null): void {
  const gone = child;
  child = null;
  gone?.emit('exit', code, signal);
  gone?.emit('close', code, signal);
}

function mockFork(): FakeChild {
  const made = new EventEmitter() as FakeChild;
  made.killed = false;
  made.send = (message) => {
    const copy = structuredClone(message) as { type: string };
    if (copy.type === 'shutdown') setImmediate(() => goAway(0, null));
    else setImmediate(() => side.run('child', () => childHears(copy)));
    return true;
  };
  made.kill = () => { made.killed = true; return true; };
  child = made;
  return made;
}

let instance: RealInstance;
let chatId: string;
let profileId: string;
const savedPepper = process.env.ENCRYPTION_MASTER_PEPPER;
const savedSend = process.send;

beforeAll(async () => {
  instance = await startRealInstance('qt-always-writes', { template: true });
  process.env.ENCRYPTION_MASTER_PEPPER ??= 'test-pepper';
  // The locator keeps one container for each process. Both sides are in this
  // one, so the container it keeps asks which side is calling.
  const real = getRepositories();
  provideRepositoryBuilder(() => new Proxy(real, {
    get: (parent, key) => Reflect.get(runtime.isJobChild() ? getChildRepositoriesProxy() : parent, key),
  }));
  _resetCachedRepositoriesForTesting();
  getRepositories();
  // The child's half of the channel: a message is on its way once it is sent.
  process.send = ((message: unknown) => {
    const to = child;
    const copy = structuredClone(message);
    setImmediate(() => side.run('parent', () => to?.emit('message', copy)));
    return true;
  }) as typeof process.send;
  const on = jest.spyOn(process, 'on').mockImplementation(((event: string, listener: (message: unknown) => void) => {
    if (event === 'message') childHears = listener;
    return process;
  }) as never);
  side.run('child', () => { require('@/lib/background-jobs/child/child-entry'); });
  on.mockRestore();
}, 240_000);
afterAll(async () => {
  await stopProcessor();
  await new Promise(resolve => setTimeout(resolve, 50));
  process.send = savedSend;
  if (savedPepper === undefined) delete process.env.ENCRYPTION_MASTER_PEPPER;
  await instance?.stop();
});

beforeEach(async () => {
  const repos = getRepositories();
  getRawDatabase()!.exec('DELETE FROM background_jobs; DELETE FROM embedding_status; DELETE FROM connection_profiles');
  getRawLLMLogsDatabase()!.exec('DELETE FROM llm_logs');
  chatId = (await repos.chats.create({
    title: 'untouched', participants: [], tags: [], contextSummary: null,
  } as unknown as Parameters<typeof repos.chats.create>[0])).id;
  profileId = (await repos.connections.create({
    name: 'Desk', provider: 'OPENAI', modelName: 'm', parameters: {}, tags: [], isCheap: true,
  } as unknown as Parameters<typeof repos.connections.create>[0])).id;
});

/** One model call, logged and counted the way every caller does it. */
const modelCall = (error?: string) => logLLMCall({
  userId: 'ffffffff-ffff-ffff-ffff-ffffffffffff',
  type: 'TITLE_GENERATION',
  chatId,
  provider: 'OPENAI',
  modelName: 'm',
  connectionProfileId: profileId,
  request: { messages: [{ role: 'user', content: 'name this chat' }] },
  response: { content: error ? '' : 'A Title', error },
  usage: { promptTokens: 100, completionTokens: 10, totalTokens: 110 },
});
const refusal = () => recordModerationRefusal({
  chatId, kind: 'text', purpose: 'cheap', refusedProfileId: profileId, refusedProfileName: 'Desk',
  provider: 'OPENAI', evidence: 'finish-reason', rerouted: false,
});

async function queue(over: Partial<BackgroundJob> = {}): Promise<BackgroundJob> {
  return getRepositories().backgroundJobs.create({
    type: 'TITLE_UPDATE', status: 'PENDING', payload: { chatId, connectionProfileId: profileId, currentInterchange: 3 }, priority: priorityForLane('backfill'),
    attempts: 0, maxAttempts: 3, lastError: null, scheduledAt: new Date(Date.now() - 1_000).toISOString(),
    startedAt: null, completedAt: null, ...over,
  } as Parameters<ReturnType<typeof getRepositories>['backgroundJobs']['create']>[0]);
}

/** Run the job through both processes until its row reads `status`. */
async function runUntil(job: BackgroundJob, ...status: string[]): Promise<void> {
  ensureProcessorRunning();
  for (let i = 0; i < 200; i++) {
    const row = await getRepositories().backgroundJobs.findById(job.id);
    if (row && status.includes(row.status)) break;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  // Whatever was still on its way lands.
  await new Promise(resolve => setTimeout(resolve, 100));
  await settlePostCommitWork();
  expect(status).toContain((await getRepositories().backgroundJobs.findById(job.id))?.status);
}

/** What the databases hold of the calls made. */
async function recorded() {
  const main = getRawDatabase()!;
  const chat = main.prepare(
    'SELECT title, totalPromptTokens AS tokens, estimatedCostUSD AS cost, moderationRefusalCount AS refusals FROM chats WHERE id = ?',
  ).get(chatId) as { title: string; tokens: number | null; cost: number | null; refusals: number };
  const profile = await getRepositories().connections.findById(profileId);
  const logs = (getRawLLMLogsDatabase()!.prepare('SELECT COUNT(*) AS n FROM llm_logs').get() as { n: number }).n;
  return { ...chat, logs, calls: profile?.automaticCallCount };
}

const once = { title: 'untouched', tokens: 100, cost: 0.25, refusals: 0, logs: 1, calls: 1 };

describe('L062: a model call is recorded however its job ends', () => {
  it('when the handler throws, and its other writes are dropped', async () => {
    mockHandler = async () => {
      await getRepositories().chats.update(chatId, { title: 'half done' });
      await modelCall('timed out');
      await refusal();
      throw new Error('the model did not answer');
    };
    await runUntil(await queue(), 'FAILED');
    expect(await recorded()).toEqual({ ...once, refusals: 1 });
  });

  it('when the job succeeds, and once only', async () => {
    mockHandler = async () => {
      await modelCall();
      await getRepositories().chats.update(chatId, { title: 'A Title' });
    };
    await runUntil(await queue(), 'COMPLETED');
    expect(await recorded()).toEqual({ ...once, title: 'A Title' });
  });

  it('when the batch cannot be applied and is rolled back', async () => {
    mockHandler = async () => {
      await modelCall();
      await getRepositories().chats.update(chatId, { title: 'half done' });
      // Refused by the repository as it is replayed: the row does not validate.
      await getRepositories().backgroundJobs.create({ type: 'NOT_A_JOB_TYPE' } as never);
    };
    await runUntil(await queue(), 'FAILED');
    expect(await recorded()).toEqual(once);
  });

  it('when the child dies before the job is done', async () => {
    mockHandler = async () => {
      await modelCall();
      setTimeout(() => side.run('parent', () => goAway(0, null)), 50);
      await new Promise(() => undefined);
    };
    await runUntil(await queue(), 'FAILED');
    expect(await recorded()).toEqual(once);
  });

  it('when nobody waited for the record, and the job was done first', async () => {
    mockHandler = async () => { void modelCall(); };
    await runUntil(await queue(), 'COMPLETED');
    expect(await recorded()).toEqual(once);
  });
});

describe('L072: an embedding that failed on its last attempt is marked as failed', () => {
  const DIMENSIONS = 8;
  let embeddingProfileId: string;
  let memoryId: string;

  beforeEach(async () => {
    const repos = getRepositories();
    getRawDatabase()!.exec('DELETE FROM embedding_profiles; DELETE FROM memories');
    embeddingProfileId = (await repos.embeddingProfiles.create({
      name: 'Vectors', provider: 'OLLAMA', modelName: 'e', isDefault: true, dimensions: DIMENSIONS, tags: [],
    } as unknown as Parameters<typeof repos.embeddingProfiles.create>[0])).id;
    const character = await repos.characters.create({ name: 'Odile' } as never);
    memoryId = (await repos.memories.create({
      characterId: character.id, content: 'The lamp was lit at nine.', summary: 'The lamp', source: 'AUTO',
      keywords: [], tags: [], importance: 0.5,
    } as never)).id;
    mockHandler = handleEmbeddingGenerate;
  });

  const embedJob = (attempts: number) => queue({
    type: 'EMBEDDING_GENERATE', attempts, payload: { entityType: 'MEMORY', entityId: memoryId, profileId: embeddingProfileId },
  });
  const statusRow = () => getRawDatabase()!
    .prepare('SELECT status, error FROM embedding_status WHERE entityId = ?').get(memoryId);
  const embedder = jest.mocked(generateEmbeddingForUser);

  it('and the start-up repair still takes it up', async () => {
    embedder.mockRejectedValue(new Error('the request timed out'));
    await runUntil(await embedJob(2), 'DEAD');

    expect(statusRow()).toEqual({ status: 'FAILED', error: 'the request timed out' });
    expect(await getRepositories().embeddingStatus.getStatsByProfileId(embeddingProfileId)).toMatchObject({ failed: 1 });
    expect((await reconcileEmbeddingDimensions()).mismatched.memories).toBe(1);
  });

  it('but not while attempts remain', async () => {
    embedder.mockRejectedValue(new Error('the request timed out'));
    await runUntil(await embedJob(0), 'FAILED');
    expect(statusRow()).toBeUndefined();
  });

  it('and a text that can never be embedded is marked at once and left alone by the repair', async () => {
    embedder.mockRejectedValue(new Error('input exceeds the context length'));
    await runUntil(await embedJob(0), 'COMPLETED');
    expect(statusRow()).toMatchObject({ status: 'FAILED' });
    expect((await reconcileEmbeddingDimensions()).mismatched.memories).toBe(0);
  });
});
