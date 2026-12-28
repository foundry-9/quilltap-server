/**
 * No background job runs through a replace restore or Delete All Data
 * (refactor 5.1, S4.P2). A job claimed before the wipe finished after it, and
 * its writes landed in the restored data: a reply appended to a restored chat,
 * or a message of a chat that no longer existed. Jobs that were waiting stayed
 * in the queue and ran against the new data.
 *
 * The databases, the processor host, the dispatcher and the applier are real.
 * Only the child process is a stand-in: it takes a job and answers when it is
 * told to, or when it is asked to go, as the real one does.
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
    trace: jest.fn(),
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
const mockFork = jest.fn();
jest.mock('child_process', () => ({
  ...jest.requireActual('child_process'),
  fork: (...args: unknown[]) => mockFork(...args),
}));

import { EventEmitter } from 'events';
import fs from 'fs';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { createBackup } from '@/lib/backup/backup-service';
import { restore } from '@/lib/backup/restore/restore';
import { handleDeleteData } from '@/lib/system-tools/delete-data';
import {
  ensureProcessorRunning, isProcessorRunning, resumeProcessor, stopProcessor, suspendProcessor,
} from '@/lib/background-jobs/host/processor-host';
import { getInFlightJobIds } from '@/lib/background-jobs/host/job-dispatcher';

type ChildJob = { id: string; attempts: number; payload: { chatId: string } };

/** `deaf` does not finish when asked; `unkillable` also outlives SIGKILL, as a child stuck in disk I/O does. */
type Temper = 'willing' | 'deaf' | 'unkillable';

/** The job child: it holds each job until told to finish it, or until it is asked to go. */
class StandInChild extends EventEmitter {
  killed = false;
  connected = true;
  asked = false;
  jobs: ChildJob[] = [];
  constructor(private readonly temper: Temper) { super(); }

  send(message: { type: string; job?: ChildJob }): boolean {
    if (message.type === 'job') this.jobs.push(message.job!);
    if (message.type === 'shutdown') {
      this.asked = true;
      if (this.temper === 'willing') setImmediate(() => { this.finishJobs(); this.goAway(0); });
    }
    return true;
  }

  kill(): boolean {
    this.killed = true;
    if (this.temper !== 'unkillable') setImmediate(() => this.goAway(null));
    return true;
  }

  /** Answer every job with one message added to its chat. A child that has gone answers nothing. */
  finishJobs(): void {
    if (!this.connected) return;
    for (const job of this.jobs.splice(0)) {
      this.emit('message', {
        type: 'job-result', jobId: job.id, attempts: job.attempts, ok: true,
        writes: [{ method: 'chats.addMessage', args: [job.payload.chatId, line('A reply from before the wipe.')] }],
      });
    }
  }

  goAway(code: number | null): void {
    if (!this.connected) return;
    this.connected = false;
    this.emit('exit', code, code === null ? 'SIGKILL' : null);
    this.emit('close', code, null);
  }
}

const seatId = crypto.randomUUID();
const line = (content: string) => ({
  id: crypto.randomUUID(), type: 'message', role: 'ASSISTANT', content, participantId: seatId, attachments: [], createdAt: new Date().toISOString(),
});

let instance: RealInstance;
let zipPath: string;
let chatId: string;
let children: StandInChild[] = [];
let temper: Temper = 'willing';

const repos = () => getRepositories();
const until = async (what: string, done: () => boolean) => {
  for (let i = 0; i < 500 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  if (!done()) throw new Error(`Never happened: ${what}`);
};
const texts = async () => (await repos().chats.getMessages(chatId)).map((m) => (m as { content?: string }).content);
/** Every message row, whether or not its chat is there. */
const messageRows = () => (getRawDatabase()!.prepare('SELECT COUNT(*) AS n FROM chat_messages').get() as { n: number }).n;
const jobIds = async () => (await repos().backgroundJobs.findAll()).map((job) => job.id);

const queueJob = (fields: Record<string, unknown> = {}) => repos().backgroundJobs.create({
  userId: SINGLE_USER_ID, type: 'TITLE_UPDATE', status: 'PENDING', payload: { chatId, connectionProfileId: crypto.randomUUID() },
  priority: 0, attempts: 0, maxAttempts: 3, lastError: null, scheduledAt: new Date().toISOString(), startedAt: null, completedAt: null,
  ...fields,
} as never);

/** One job running in the child, and one of each kind that waits or is finished. */
async function runOneJobAndLeaveOthersWaiting(): Promise<string[]> {
  const later = new Date(Date.now() + 3_600_000).toISOString();
  await queueJob();
  for (const status of ['PENDING', 'FAILED', 'HELD', 'PAUSED', 'DEAD', 'COMPLETED']) await queueJob({ status, scheduledAt: later });
  ensureProcessorRunning();
  await until('the child is given the job', () => (children[0]?.jobs.length ?? 0) === 1);
  return jobIds();
}

/** Let whatever still runs finish, late, and be applied. */
async function finishWhatStillRuns(): Promise<void> {
  for (const child of children) child.finishJobs();
  await until('no job is in flight', () => getInFlightJobIds().length === 0);
  await new Promise((resolve) => setTimeout(resolve, 100));
}

const deleteAllData = () => handleDeleteData(
  new Request('http://localhost/api/v1/system/tools?action=delete-data', { method: 'POST', body: JSON.stringify({ confirm: 'DELETE_ALL_MY_DATA' }) }),
  { user: { id: SINGLE_USER_ID } } as never,
);

beforeAll(async () => {
  instance = await startRealInstance('restore-job-running');
  const now = new Date().toISOString();
  const seat = { id: seatId, type: 'CHARACTER', characterId: crypto.randomUUID(), controlledBy: 'llm', status: 'active', isActive: true, displayOrder: 0, createdAt: now, updatedAt: now };
  ({ id: chatId } = await repos().chats.create({ title: 'The Lamplighters', participants: [seat] } as never));
  await repos().chats.addMessage(chatId, line('The lamps are lit.') as never);
  // Indexed for search, so that a restore has no render of its own to queue.
  await repos().conversationChunks.upsert({
    chatId, interchangeIndex: 0, content: 'The lamps are lit.', participantNames: [], messageIds: [], embedding: new Float32Array([1, 0, 0]),
  } as never);
  ({ zipPath } = await createBackup(SINGLE_USER_ID));
}, 240_000);

beforeEach(async () => {
  children = [];
  temper = 'willing';
  mockFork.mockReset().mockImplementation(() => {
    const child = new StandInChild(temper);
    children.push(child);
    return child;
  });
  await restore(zipPath, { mode: 'replace' });
  expect(await texts()).toEqual(['The lamps are lit.']);
}, 240_000);

afterEach(async () => {
  temper = 'willing';
  for (const child of children) if (child.killed) child.goAway(null);
  resumeProcessor('lock');
  await stopProcessor();
  getRawDatabase()!.prepare('DELETE FROM background_jobs').run();
});

afterAll(async () => {
  if (zipPath) fs.rmSync(zipPath, { force: true });
  await instance?.stop();
});

describe('a replace restore (L058)', () => {
  it('ends with nothing a running job wrote, and no job from before', async () => {
    const before = await runOneJobAndLeaveOthersWaiting();
    expect(before).toHaveLength(7);

    await restore(zipPath, { mode: 'replace' });
    await finishWhatStillRuns();

    expect(await texts()).toEqual(['The lamps are lit.']);
    expect(messageRows()).toBe(1);
    expect(await jobIds()).toEqual([]);
    // The queue goes on afterwards, in a child that has seen none of the old data.
    expect(children[0].asked).toBe(true);
    expect(isProcessorRunning()).toBe(true);
    await queueJob();
    ensureProcessorRunning();
    await until('the new child is given a job', () => (children[1]?.jobs.length ?? 0) === 1);
  }, 240_000);

  it('does not wait for a job that will not finish, and takes nothing from it', async () => {
    temper = 'deaf';
    await runOneJobAndLeaveOthersWaiting();

    await restore(zipPath, { mode: 'replace' });
    await finishWhatStillRuns();

    expect(children[0].killed).toBe(true);
    expect(await texts()).toEqual(['The lamps are lit.']);
    expect(await jobIds()).toEqual([]);
  }, 240_000);
});

describe('Delete All Data (L058)', () => {
  it('leaves no message a running job wrote, and no job', async () => {
    await runOneJobAndLeaveOthersWaiting();

    expect((await deleteAllData()).status).toBe(200);
    await finishWhatStillRuns();

    expect(messageRows()).toBe(0);
    expect(await jobIds()).toEqual([]);
    expect(isProcessorRunning()).toBe(true);
  }, 240_000);
});

describe('a job child that cannot be stopped', () => {
  it.each([
    ['a replace restore', async () => {
      await expect(restore(zipPath, { mode: 'replace' })).rejects.toThrow(/nothing has been deleted/);
    }],
    ['Delete All Data', async () => {
      const response = await deleteAllData();
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: 'JOBS_STILL_RUNNING', error: expect.stringMatching(/nothing has been deleted/) });
    }],
  ])('%s deletes nothing, and can be tried again once the child has gone', async (_what, wipe) => {
    temper = 'unkillable';
    await repos().chats.addMessage(chatId, line('Written since the backup.') as never);
    const before = await runOneJobAndLeaveOthersWaiting();

    await wipe();

    expect(children[0].killed).toBe(true);
    expect(await texts()).toEqual(['The lamps are lit.', 'Written since the backup.']);
    expect(await jobIds()).toEqual(before);
    // Again while it lingers: still refused.
    await wipe();
    expect(await texts()).toHaveLength(2);

    // Its result, read late, goes into the data it was made from, and the
    // queue goes on in a child that can be stopped.
    temper = 'willing';
    children[0].finishJobs();
    children[0].goAway(null);
    expect(children).toHaveLength(2);
    await restore(zipPath, { mode: 'replace' });
    expect(await texts()).toEqual(['The lamps are lit.']);
    expect(await jobIds()).toEqual([]);
  }, 240_000);
});

describe('what is not a wipe', () => {
  it('leaves the jobs alone when the backup cannot be read', async () => {
    const before = await runOneJobAndLeaveOthersWaiting();

    await expect(restore(`${zipPath}.missing`, { mode: 'replace' })).rejects.toThrow();

    expect(children[0].asked).toBe(false);
    expect(await jobIds()).toEqual(before);
  }, 240_000);

  it('leaves the jobs running while a backup is imported as new data', async () => {
    const before = await runOneJobAndLeaveOthersWaiting();

    await restore(zipPath, { mode: 'new-account' });

    expect(children[0].asked).toBe(false);
    expect(await jobIds()).toEqual(expect.arrayContaining(before));
    await finishWhatStillRuns();
    expect(await texts()).toEqual(['The lamps are lit.', 'A reply from before the wipe.']);
  }, 240_000);
});

it('a restore that ends does not release a lock', async () => {
  await suspendProcessor('lock');

  await restore(zipPath, { mode: 'replace' });
  ensureProcessorRunning();
  expect(mockFork).not.toHaveBeenCalled();

  resumeProcessor('lock');
  expect(mockFork).toHaveBeenCalledTimes(1);
}, 240_000);
