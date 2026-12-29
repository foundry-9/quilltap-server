/**
 * What a job asks the server to do at once is done only while the job still
 * holds its row (L078, refactor 5.1 S4.P12).
 *
 * Regenerate all deletes the rows of the extractions that are running, but
 * their handlers run on. Each memory such a handler still formed was saved over
 * a host call, and could come after the fresh rebuild had listed what to wipe:
 * it then stood beside the rebuilt ones. So every host call names its job and
 * attempt, and is refused when the row is gone or has moved on.
 *
 * Real SQLite, the real child entry, host-call client, processor host and
 * dispatcher. Only the fork is a stand-in, as in `always-writes`.
 */

// --- Mocks (hoisted). A copy of __tests__/helpers/real-instance-mocks.ts with
// a logger that also takes the job child's transport.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: jest.requireActual(`${process.cwd()}/node_modules/better-sqlite3`),
}));
jest.unmock('@/lib/database/manager');
jest.unmock('@/lib/repositories/factory');
jest.unmock('@/lib/plugins/provider-validation');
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
jest.mock('@/lib/background-jobs/handlers/child-handlers', () => ({ getHandler: (type: string) => mockHandlerFor(type) }));

import { EventEmitter } from 'events';

import { startRealInstance, type RealInstance } from '@/__tests__/helpers/real-instance';
import { sqliteError } from '@/__tests__/helpers/sqlite-fault';
import { callHost } from '@/lib/background-jobs/child/host-rpc-client';
import { getChildRepositoriesProxy } from '@/lib/background-jobs/child/child-repositories-proxy';
import { settlePostCommitWork } from '@/lib/background-jobs/host/job-dispatcher';
import { ensureProcessorRunning, stopProcessor } from '@/lib/background-jobs/host/processor-host';
import { priorityForLane } from '@/lib/background-jobs/job-lanes';
import { startRegenerateAll } from '@/lib/background-jobs/regenerate-all-sweep';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { withConnectionTurn } from '@/lib/database/connection-turn';
import { admitPreparedCandidate } from '@/lib/memory/admission';
import * as runtime from '@/lib/process/runtime';
import { getRepositories } from '@/lib/repositories/factory';
import type { BackgroundJob } from '@/lib/schemas/types';
// By its path: the Jest configs map the `@/` name to the factory.
import { _resetCachedRepositoriesForTesting, provideRepositoryBuilder } from '../../../../lib/repositories/locator';

const side = (runtime as unknown as { side: { run<T>(where: 'parent' | 'child', work: () => T): T } }).side;
const inServer = <T>(work: () => Promise<T>) => side.run('parent', work);

/** What the child runs for an extraction, the job under test. Every other job does nothing. */
let extraction: (job: BackgroundJob) => Promise<void>;
function mockHandlerFor(type: string) {
  return async (job: BackgroundJob) => { if (type === 'MEMORY_EXTRACTION') await extraction(job); };
}
/** A clone's typed array is of Node's realm, which Jest's `instanceof` does not know. */
function ofThisRealm(message: unknown): unknown {
  const sent = message as { type?: string; args?: Array<{ embedding?: Float32Array }> };
  if (sent.type === 'host-rpc') {
    for (const arg of sent.args ?? []) if (arg?.embedding) arg.embedding = new Float32Array(arg.embedding);
  }
  return message;
}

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
let holderId: string;
const savedPepper = process.env.ENCRYPTION_MASTER_PEPPER;
const savedSend = process.send;

beforeAll(async () => {
  instance = await startRealInstance('qt-host-calls', { template: true });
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
    const copy = ofThisRealm(structuredClone(message));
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
  getRawDatabase()!.exec('DELETE FROM background_jobs; DELETE FROM memories; DELETE FROM connection_profiles');
  await repos.connections.create({
    name: 'Desk', provider: 'OPENAI', modelName: 'm', parameters: {}, tags: [], isCheap: true,
  } as never);
  chatId = (await repos.chats.create({ title: 'The Flood', participants: [], tags: [], contextSummary: null } as never)).id;
  holderId = (await repos.characters.create({ name: 'Odile' } as never)).id;
});
afterEach(() => { jest.restoreAllMocks(); });

/** What the running extraction does with a memory it has formed. No two are alike. */
let formed = 0;
const admit = (content: string) => {
  const embedding = new Float32Array(16);
  embedding[formed++ % 16] = 1;
  return admitPreparedCandidate({
    row: { characterId: holderId, content, summary: content, chatId, source: 'AUTO' },
    embedding, embeddingAttempts: 1, notes: [],
  }, { userId: 'ffffffff-ffff-ffff-ffff-ffffffffffff' });
};
const remembered = () => (getRawDatabase()!.prepare('SELECT content FROM memories ORDER BY content').all() as Array<{ content: string }>)
  .map(row => row.content);
const messageOf = (error: unknown) => `${(error as Error).name}: ${(error as Error).message}`;

/** Run one extraction through both processes. Answers what `work` answered, once its handler has ended. */
async function runExtraction<T>(work: (job: BackgroundJob) => Promise<T>): Promise<T> {
  let done: (answer: T) => void = () => {};
  let failed: (error: unknown) => void = () => {};
  const answer = new Promise<T>((resolve, reject) => { done = resolve; failed = reject; });
  extraction = async job => { await work(job).then(done, failed); };
  await getRepositories().backgroundJobs.create({
    type: 'MEMORY_EXTRACTION', status: 'PENDING', payload: { chatId, turnOpenerMessageId: null, connectionProfileId: chatId },
    priority: priorityForLane('backfill'), attempts: 0, maxAttempts: 3, lastError: null,
    scheduledAt: new Date(Date.now() - 1_000).toISOString(), startedAt: null, completedAt: null,
  });
  ensureProcessorRunning();
  const result = await answer;
  await new Promise(resolve => setTimeout(resolve, 100));
  await settlePostCommitWork();
  return result;
}

it('saves what a running job forms', async () => {
  await runExtraction(async () => { await admit('The lamp was lit at nine.'); await admit('The tide was high.'); });
  expect(remembered()).toEqual(['The lamp was lit at nine.', 'The tide was high.']);
});

it('L078: saves nothing more of an extraction once Regenerate all was pressed', async () => {
  const refusal = await runExtraction(async () => {
    await admit('Formed before the press.');
    await inServer(startRegenerateAll);
    return admit('Formed after the press.').then(() => 'saved', messageOf);
  });
  expect(refusal).toMatch(/^JobNoLongerClaimedError: /);
  expect(remembered()).toEqual(['Formed before the press.']);
});

it.each([
  ['is running another attempt', "UPDATE background_jobs SET attempts = attempts + 1 WHERE type = 'MEMORY_EXTRACTION'"],
  ['was handed back for a retry', "UPDATE background_jobs SET status = 'FAILED', scheduledAt = '2999-01-01T00:00:00.000Z' WHERE type = 'MEMORY_EXTRACTION'"],
])('saves nothing of an attempt whose row %s', async (_how, change) => {
  const refusal = await runExtraction(async () => {
    getRawDatabase()!.exec(change);
    return admit('Formed too late.').then(() => 'saved', messageOf);
  });
  expect(refusal).toMatch(/^JobNoLongerClaimedError: /);
  expect(remembered()).toEqual([]);
});

it('saves nothing when it cannot read whether the job still holds its row', async () => {
  const answer = await runExtraction(async () => {
    const db = getRawDatabase()!;
    const prepare = db.prepare.bind(db);
    const broken = jest.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
      if (/^\s*SELECT\b[\s\S]*\bFROM\s+"?background_jobs\b/i.test(sql)) throw sqliteError('SQLITE_IOERR');
      return prepare(sql);
    }) as never);
    try {
      return await admit('Formed in the dark.').then(() => 'saved', messageOf);
    } finally {
      broken.mockRestore();
    }
  });
  expect(answer).not.toBe('saved');
  expect(answer).not.toMatch(/JobNoLongerClaimedError/);
  expect(remembered()).toEqual([]);
});

it('does not go by a delete that is undone', async () => {
  const answer = await runExtraction(async () => {
    const undone = inServer(() => withConnectionTurn('main', 'a batch that fails', async () => {
      const db = getRawDatabase()!;
      db.exec("BEGIN; DELETE FROM background_jobs WHERE type = 'MEMORY_EXTRACTION'");
      await new Promise(resolve => setTimeout(resolve, 100));
      db.exec('ROLLBACK');
    }));
    const saved = await admit('Formed meanwhile.').then(() => 'saved', messageOf);
    await undone;
    return saved;
  });
  expect(answer).toBe('saved');
  expect(remembered()).toEqual(['Formed meanwhile.']);
});

it('asks for nothing outside a job', async () => {
  const sent = jest.spyOn(process, 'send' as never);
  const answer = await side.run('child', () => callHost('countRecentAdmissions', holderId, 0).then(() => 'answered', messageOf));
  expect(answer).toMatch(/outside a job/);
  expect(sent).not.toHaveBeenCalled();
});
