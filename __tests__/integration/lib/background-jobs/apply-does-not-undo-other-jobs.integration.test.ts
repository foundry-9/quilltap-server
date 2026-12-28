/**
 * Whatever the dispatcher writes to the job queue stands on its own: a claim,
 * a completion or a failure never lands inside the transaction another job's
 * writes are being applied in, so it cannot be undone when those writes fail.
 *
 * The applied writes are async repository calls on the one connection the
 * dispatcher claims with. Two results that arrive together let one job's
 * claim run between the other's BEGIN and ROLLBACK: the claimed job went back
 * to waiting while the child was running it, and it was claimed again (L054).
 *
 * Real SQLite, the real dispatcher and the real queue; only the fork is a
 * stand-in that records what the child is sent.
 */

// --- Mocks (hoisted). The block a real-instance suite copies; see
// __tests__/helpers/real-instance.ts.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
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
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
jest.mock('@/lib/background-jobs/host/processor-host', () => ({
  sendToChild: jest.fn(() => true),
  notifyChild: jest.fn(),
}));

import { randomUUID } from 'crypto';

import { startRealInstance, type RealInstance } from '@/__tests__/helpers/real-instance';
import { priorityForLane } from '@/lib/background-jobs/job-lanes';
import {
  dispatcherWake,
  handleChildJobResult,
  settlePostCommitWork,
  stopDispatcher,
} from '@/lib/background-jobs/host/job-dispatcher';
import { sendToChild } from '@/lib/background-jobs/host/processor-host';
import type { ChildJobResultMessage, ChildWritePayload } from '@/lib/background-jobs/ipc-types';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { withConnectionTurn } from '@/lib/database/connection-turn';
import { getRepositories } from '@/lib/repositories/factory';
import type { BackgroundJob } from '@/lib/schemas/types';

let instance: RealInstance;
let chatId: string;

beforeAll(async () => {
  instance = await startRealInstance('qt-apply-turn');
}, 240_000);
afterAll(async () => {
  await instance?.stop();
});

type NewJob = Parameters<ReturnType<typeof getRepositories>['backgroundJobs']['create']>[0];

function jobRow(status: 'PROCESSING' | 'PENDING'): NewJob {
  const claimed = status === 'PROCESSING';
  return {
    type: 'TITLE_UPDATE',
    status,
    payload: { chatId },
    priority: priorityForLane('backfill'),
    attempts: claimed ? 1 : 0,
    maxAttempts: 3,
    lastError: null,
    scheduledAt: new Date(Date.now() - 1_000).toISOString(),
    startedAt: claimed ? new Date().toISOString() : null,
    completedAt: null,
  };
}

/** The dispatcher as it is while `inFlight` run in the child and it is claiming. */
function dispatcherRunning(inFlight: BackgroundJob[], maxInFlight = 4): void {
  globalThis.__quilltapJobDispatcher = {
    pollTimer: null,
    stuckCheckTimer: null,
    wakeTimer: null,
    inFlight: new Map(inFlight.map(job => [job.id, job])),
    claiming: false,
    running: true,
    maxInFlight,
    applyChain: Promise.resolve(),
    postCommitWork: new Set(),
    orphansReset: true,
  };
}

const retitle = (title: string): ChildWritePayload => ({ method: 'chats.update', args: [chatId, { title }] });
/** A write the repository refuses, the way it refuses it: the row does not validate. */
const refused = (): ChildWritePayload => ({
  method: 'backgroundJobs.create',
  args: [{ ...jobRow('PENDING'), type: 'NOT_A_JOB_TYPE' }],
});
const succeeded = (job: BackgroundJob, writes: ChildWritePayload[]): ChildJobResultMessage => ({
  type: 'job-result', jobId: job.id, ok: true, attempts: job.attempts, writes,
});
const failed = (job: BackgroundJob): ChildJobResultMessage => ({
  type: 'job-result', jobId: job.id, ok: false, attempts: job.attempts, writes: [], error: { message: 'the model did not answer' },
});

/** `writes` retitlings, and a last write that fails when `fails`. */
const batch = (writes: number, fails: boolean): ChildWritePayload[] => [
  ...Array.from({ length: writes }, (_, i) => retitle(`from B, ${i}`)),
  ...(fails ? [refused()] : []),
];

async function rowOf(job: BackgroundJob): Promise<string> {
  const row = await getRepositories().backgroundJobs.findById(job.id);
  return `${row?.status}/${row?.attempts}`;
}

const timesSent = (job: BackgroundJob): number =>
  jest.mocked(sendToChild).mock.calls.filter(([msg]) => msg.type === 'job' && msg.job.id === job.id).length;

/** Claims follow a result without being waited for: let every one of them finish. */
async function settle(): Promise<void> {
  await settlePostCommitWork();
  await new Promise(resolve => setTimeout(resolve, 300));
}

/** Every change of the queue the dispatcher starts, and whether a transaction was open at that moment. */
function watchQueueWrites(): Array<{ method: string; inTransaction: boolean }> {
  const seen: Array<{ method: string; inTransaction: boolean }> = [];
  const jobs = getRepositories().backgroundJobs;
  for (const method of ['claimNextJob', 'markCompleted', 'markFailed'] as const) {
    const original = (jobs[method] as (...args: unknown[]) => Promise<unknown>).bind(jobs);
    jest.spyOn(jobs, method).mockImplementation(((...args: unknown[]) => {
      seen.push({ method, inTransaction: getRawDatabase()!.inTransaction });
      return original(...args);
    }) as never);
  }
  return seen;
}

describe('a job whose writes fail undoes nothing of another job', () => {
  let a: BackgroundJob;
  let b: BackgroundJob;
  let c: BackgroundJob;

  beforeEach(async () => {
    const repos = getRepositories();
    getRawDatabase()!.exec('DELETE FROM background_jobs');
    const chat = await repos.chats.create({
      title: 'untouched', participants: [], tags: [], contextSummary: null,
    } as unknown as Parameters<typeof repos.chats.create>[0]);
    chatId = chat.id;
    a = await repos.backgroundJobs.create(jobRow('PROCESSING'));
    b = await repos.backgroundJobs.create(jobRow('PROCESSING'));
    c = await repos.backgroundJobs.create(jobRow('PENDING'));
    dispatcherRunning([a, b]);
    jest.mocked(sendToChild).mockClear();
  });
  afterEach(() => {
    jest.restoreAllMocks();
    globalThis.__quilltapJobDispatcher = undefined;
  });

  it.each([1, 6, 25])('a job claimed meanwhile is sent to the child once (%i writes before the failure)', async writes => {
    await Promise.all([
      handleChildJobResult(succeeded(a, [retitle('from A')])),
      handleChildJobResult(succeeded(b, batch(writes, true))),
    ]);
    await settle();

    expect(timesSent(c)).toBe(1);
    expect(await rowOf(c)).toBe('PROCESSING/1');
    expect(await rowOf(a)).toBe('COMPLETED/1');
    expect(await rowOf(b)).toBe('FAILED/1');
    // Nothing of B's is left, and A's own write stands.
    expect((await getRepositories().chats.findById(chatId))?.title).toBe('from A');
  });

  it.each([1, 6, 25])('and when both batches land (%i writes)', async writes => {
    await Promise.all([
      handleChildJobResult(succeeded(a, [retitle('from A')])),
      handleChildJobResult(succeeded(b, batch(writes, false))),
    ]);
    await settle();

    expect(timesSent(c)).toBe(1);
    expect([await rowOf(a), await rowOf(b), await rowOf(c)]).toEqual(['COMPLETED/1', 'COMPLETED/1', 'PROCESSING/1']);
    expect((await getRepositories().chats.findById(chatId))?.title).toBe(`from B, ${writes - 1}`);
  });

  // A job that wrote nothing has no apply to wait behind: its completion used
  // to run at once, whatever was open.
  it.each([1, 6, 25])('the completion of a job that wrote nothing stands (%i writes before the failure)', async writes => {
    await Promise.all([
      handleChildJobResult(succeeded(b, batch(writes, true))),
      handleChildJobResult(succeeded(a, [])),
    ]);
    await settle();

    expect(await rowOf(a)).toBe('COMPLETED/1');
    expect(await rowOf(b)).toBe('FAILED/1');
    expect(timesSent(a)).toBe(0);
  });

  it.each([1, 6, 25])('the failure of a job the child gave up on stands (%i writes before the failure)', async writes => {
    await Promise.all([
      handleChildJobResult(succeeded(b, batch(writes, true))),
      handleChildJobResult(failed(a)),
    ]);
    await settle();

    expect(await rowOf(a)).toBe('FAILED/1');
    expect((await getRepositories().backgroundJobs.findById(a.id))?.lastError).toBe('the model did not answer');
    expect(await rowOf(b)).toBe('FAILED/1');
  });

  it.each([1, 6, 25])('the failure of a job whose own writes failed stands (%i writes before each failure)', async writes => {
    await Promise.all([
      handleChildJobResult(succeeded(a, batch(writes, true))),
      handleChildJobResult(succeeded(b, batch(writes, true))),
    ]);
    await settle();

    expect(await rowOf(a)).toBe('FAILED/1');
    expect(await rowOf(b)).toBe('FAILED/1');
    expect(timesSent(c)).toBe(1);
    expect(await rowOf(c)).toBe('PROCESSING/1');
    expect((await getRepositories().chats.findById(chatId))?.title).toBe('untouched');
  });

  // What a failed room turn leaves to be put right is written by the dispatcher
  // as well, once the failure is recorded.
  it.each([1, 6, 25])('a room paused because its turn failed stays paused (%i writes before each failure)', async writes => {
    const repos = getRepositories();
    const runId = randomUUID();
    const room = await repos.chats.create({
      title: 'a room', participants: [], tags: [], contextSummary: null,
      chatType: 'autonomous', currentRunId: runId, runState: 'running',
    } as unknown as Parameters<typeof repos.chats.create>[0]);
    const turn = await repos.backgroundJobs.create({
      ...jobRow('PROCESSING'), type: 'AUTONOMOUS_ROOM_TURN', payload: { chatId: room.id, runId }, maxAttempts: 1,
    });
    dispatcherRunning([turn, b]);

    await Promise.all([
      handleChildJobResult(succeeded(turn, batch(writes, true))),
      handleChildJobResult(succeeded(b, batch(writes, true))),
    ]);
    await settle();

    expect(await rowOf(turn)).toBe('DEAD/1');
    expect((await repos.chats.findById(room.id))?.runState).toBe('paused');
  });

  it.each([
    ['both wrote', () => [succeeded(a, [retitle('from A')]), succeeded(b, batch(6, true))]],
    ['one wrote nothing', () => [succeeded(b, batch(6, true)), succeeded(a, [])]],
    ['one failed in the child', () => [succeeded(b, batch(6, true)), failed(a)]],
  ])('no claim, completion or failure starts while a transaction is open: %s', async (_name, results) => {
    const seen = watchQueueWrites();
    await Promise.all(results().map(result => handleChildJobResult(result)));
    await settle();

    expect(seen.map(s => s.method)).toEqual(expect.arrayContaining(['claimNextJob', 'markFailed']));
    expect(seen.filter(s => s.inTransaction)).toEqual([]);
  });

  // A replayed write can queue work and so wake the claim loop, from inside
  // the transaction it is made in.
  it('a claim woken by a write being applied waits for the end of the transaction', async () => {
    const seen = watchQueueWrites();
    const { chats } = getRepositories();
    const update = chats.update.bind(chats);
    jest.spyOn(chats, 'update').mockImplementation(async (...args) => {
      dispatcherWake();
      return update(...args);
    });

    await handleChildJobResult(succeeded(b, batch(6, true)));
    await settle();

    expect(seen.map(s => s.method)).toContain('claimNextJob');
    expect(seen.filter(s => s.inTransaction)).toEqual([]);
    expect(timesSent(c)).toBe(1);
    expect(await rowOf(c)).toBe('PROCESSING/1');
  });

  it('a claim still waiting for its turn when the dispatcher is stopped is not made', async () => {
    let letGo: () => void = () => {};
    const held = withConnectionTurn('main', 'a long apply', () => new Promise<void>(resolve => { letGo = resolve; }));
    dispatcherWake();
    await new Promise(resolve => setTimeout(resolve, 50));
    stopDispatcher();
    letGo();
    await held;
    await settle();

    expect(timesSent(c)).toBe(0);
    expect(await rowOf(c)).toBe('PENDING/0');
  });
});
