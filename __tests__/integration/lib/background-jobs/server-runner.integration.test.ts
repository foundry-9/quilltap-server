/**
 * Jobs that run in the server process (`lib/background-jobs/host/server-runner.ts`).
 *
 * No type runs there yet, so two borrow the place: a room's turn, which has a
 * pool of its own, and a history's sweep, which shares the other. Their real
 * handlers are not used.
 *
 * Real SQLite, the real queue, dispatcher and processor host. The fork is a
 * stand-in that keeps what it is sent, and the waits of a stop are short.
 */

const mockFork = jest.fn();
jest.mock('child_process', () => ({ ...jest.requireActual('child_process'), fork: () => mockFork() }));
jest.mock('@/lib/background-jobs/host/stop-limits', () => ({
  ...jest.requireActual('@/lib/background-jobs/host/stop-limits'),
  CHILD_DRAIN_TIMEOUT_MS: 150,
  CHILD_KILL_GRACE_MS: 60,
  CHILD_SHUTDOWN_KILL_GRACE_MS: 60,
}));
jest.mock('@/lib/background-jobs/definitions', () => {
  const actual = jest.requireActual<typeof import('@/lib/background-jobs/definitions')>('@/lib/background-jobs/definitions');
  const JOB_DEFINITIONS = {
    ...actual.JOB_DEFINITIONS,
    AUTONOMOUS_ROOM_TURN: { ...actual.JOB_DEFINITIONS.AUTONOMOUS_ROOM_TURN, runsIn: 'server' },
    HISTORY_SWEEP: { ...actual.JOB_DEFINITIONS.HISTORY_SWEEP, runsIn: 'server' },
  };
  return { ...actual, JOB_DEFINITIONS, definitionOf: (type: string) => (JOB_DEFINITIONS as Record<string, unknown>)[type] };
});

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';
import { EventEmitter } from 'events';

import { startRealInstance, type RealInstance } from '@/__tests__/helpers/real-instance';
import { getAutonomousRunId, runWithAutonomousRunId } from '@/lib/background-jobs/autonomous-run-context';
import { provideServerHandlers } from '@/lib/background-jobs/handlers/registry';
import { dispatcherWake, resetStuckJobs, settlePostCommitWork } from '@/lib/background-jobs/host/job-dispatcher';
import {
  drainJobChildForShutdown,
  ensureProcessorRunning,
  getProcessorStatus,
  restartJobChildForCodeChange,
  resumeProcessor,
  stopProcessor,
  suspendProcessor,
} from '@/lib/background-jobs/host/processor-host';
import { hasServerJobs, startServerJob } from '@/lib/background-jobs/host/server-runner';
import { enqueue } from '@/lib/background-jobs/queue-service';
import { JobsStillRunningError, withJobsSuspended } from '@/lib/background-jobs/suspension';
import { currentTurnStopSignal, runWithTurnControl, stopActiveTurns } from '@/lib/chat/turn-control';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { logger } from '@/lib/logger';
import { operationsOpenSince } from '@/lib/process/open-operations';
import {
  allowRunsAfterUnlock, currentRunStopSignal, holdRunsForLock, stopRunsForLock, untilRunStopped,
} from '@/lib/process/stoppable-runs';
import { isInDryScope, runDry } from '@/lib/repositories/dry-scope';
import { getRepositories } from '@/lib/repositories/factory';
import type { BackgroundJob } from '@/lib/schemas/types';

let instance: RealInstance;
const savedPepper = process.env.ENCRYPTION_MASTER_PEPPER;

beforeAll(async () => {
  instance = await startRealInstance('qt-server-runner', { template: true });
  process.env.ENCRYPTION_MASTER_PEPPER ??= 'test-pepper';
}, 240_000);
afterAll(async () => {
  if (savedPepper === undefined) delete process.env.ENCRYPTION_MASTER_PEPPER;
  await instance?.stop();
});

const pause = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });
async function until(what: string, yes: () => boolean): Promise<void> {
  for (let i = 0; i < 300 && !yes(); i++) await pause(10);
  if (!yes()) throw new Error(`Never came: ${what}`);
}

// ---------------------------------------------------------------------------
// The two processes
// ---------------------------------------------------------------------------

type FakeChild = EventEmitter & { killed: boolean; send(message: unknown): boolean; kill(): boolean };
let child: FakeChild | null = null;
let sentToChild: BackgroundJob[] = [];

function childGoes(code: number | null): void {
  const gone = child;
  child = null;
  gone?.emit('exit', code, null);
  gone?.emit('close', code, null);
}
mockFork.mockImplementation(() => {
  const made = Object.assign(new EventEmitter(), {
    killed: false,
    send(message: { type: string; job?: BackgroundJob }) {
      if (message.type === 'job') sentToChild.push(message.job!);
      if (message.type === 'shutdown') setImmediate(() => childGoes(0));
      return true;
    },
    kill: () => true,
  });
  child = made;
  return made;
});

/** What the handlers in the server do, by the subject of their job; unset, they wait to be let go. */
let work: (job: BackgroundJob) => Promise<void>;
/** The jobs whose handlers have begun, in order, and how to end each. */
let begun: BackgroundJob[] = [];
let letGo = new Map<string, () => void>();
const waits = (job: BackgroundJob) => new Promise<void>(resolve => { letGo.set(job.id, resolve); });

beforeEach(() => {
  getRawDatabase()!.exec('DELETE FROM background_jobs');
  sentToChild = [];
  begun = [];
  letGo = new Map();
  work = waits;
  provideServerHandlers(async () => ({
    getServerHandler: () => async job => {
      begun.push(job);
      await work(job);
    },
  }));
});
afterEach(async () => {
  allowRunsAfterUnlock();
  work = async () => undefined;
  // No start of an ended case reaches the next one.
  if (globalThis.__quilltapJobHost) globalThis.__quilltapJobHost.shuttingDown = true;
  await until('the end of every handler', () => {
    for (const end of letGo.values()) end();
    return !hasServerJobs();
  });
  await stopProcessor();
  await settlePostCommitWork();
  globalThis.__quilltapJobHost = undefined;
  globalThis.__quilltapJobDispatcher = undefined;
});

const row = (id: string) => getRawDatabase()!
  .prepare('SELECT status, attempts, lastError FROM background_jobs WHERE id = ?')
  .get(id) as { status: string; attempts: number; lastError: string | null };
const statusOf = (id: string) => row(id).status;
const beganIds = () => begun.map(job => job.id);

async function newRoom(): Promise<{ chatId: string; runId: string }> {
  const runId = randomUUID();
  const chat = await getRepositories().chats.create({
    title: 'The card room', participants: [], tags: [], contextSummary: null,
    chatType: 'autonomous', runState: 'running', currentRunId: runId,
  } as never);
  return { chatId: chat.id, runId };
}
const askTurn = async (room?: { chatId: string; runId: string }) => (await enqueue('AUTONOMOUS_ROOM_TURN', room ?? await newRoom())).jobId;
const askSweep = async (historyId = randomUUID()) => (await enqueue('HISTORY_SWEEP', { historyId })).jobId;
const askTitle = async () => (await enqueue('TITLE_UPDATE', {
  chatId: randomUUID(), connectionProfileId: randomUUID(), currentInterchange: 3,
})).jobId;
async function started(id: string): Promise<BackgroundJob> {
  await until(`the start of ${id}`, () => beganIds().includes(id));
  return begun.find(job => job.id === id)!;
}
/** Long enough for a job that could be claimed to have been. */
const nothingMoreStarts = async () => {
  dispatcherWake();
  await pause(120);
};

// ---------------------------------------------------------------------------

describe('a job in the server', () => {
  it('is run here and not sent to the child, and its row is completed', async () => {
    const id = await askSweep();
    const job = await started(id);
    expect(job.attempts).toBe(1);
    expect(statusOf(id)).toBe('PROCESSING');
    expect(getProcessorStatus()).toMatchObject({ processing: true, inFlight: 1 });
    letGo.get(id)!();
    await until('the completion', () => statusOf(id) === 'COMPLETED');
    expect(sentToChild).toEqual([]);
  });

  it('that throws is failed with its error, and what it wrote stands', async () => {
    const { chatId } = await newRoom();
    work = async () => {
      await getRepositories().chats.update(chatId, { title: 'Half done' });
      throw new Error('The archivist did not answer');
    };
    const id = await askSweep();
    await until('the failure', () => statusOf(id) === 'FAILED');
    expect(row(id)).toMatchObject({ attempts: 1, lastError: 'The archivist did not answer' });
    expect((await getRepositories().chats.findById(chatId))?.title).toBe('Half done');
  });

  it('that is a failed turn leaves its room paused', async () => {
    const room = await newRoom();
    work = async () => { throw new Error('The dealer fainted'); };
    const id = await askTurn(room);
    await until('the end', () => statusOf(id) === 'DEAD');
    await until('the end of the job', () => !hasServerJobs());
    expect((await getRepositories().chats.findById(room.chatId))?.runState).toBe('paused');
  });

  it('is not taken for a stuck one', async () => {
    const id = await askSweep();
    await started(id);
    getRawDatabase()!.prepare('UPDATE background_jobs SET startedAt = ? WHERE id = ?').run('2020-01-01T00:00:00.000Z', id);
    expect(await resetStuckJobs(1)).toBe(0);
    expect(statusOf(id)).toBe('PROCESSING');
  });

  it('is marked open once, by its type, and logs how long it held the event loop', async () => {
    let open: string[] = [];
    work = async () => {
      open = operationsOpenSince(performance.now());
      const end = performance.now() + 60;
      while (performance.now() < end) { /* hold the thread */ }
    };
    const id = await askSweep();
    await until('the completion', () => statusOf(id) === 'COMPLETED');
    expect(open.filter(label => label.includes('HISTORY_SWEEP'))).toEqual(['HISTORY_SWEEP']);

    const at = jest.mocked(logger.child).mock.calls.findIndex(([context]) => context.module === 'jobs:server-runner');
    const debug = (jest.mocked(logger.child).mock.results[at].value as { debug: jest.Mock }).debug;
    const [, delay] = debug.mock.calls.find(([message, meta]) => /^Event loop delay/.test(message) && meta.jobId === id)!;
    expect(delay).toMatchObject({ type: 'HISTORY_SWEEP', p50Ms: expect.any(Number), p99Ms: expect.any(Number) });
    expect(delay.maxMs).toBeGreaterThan(40);
  });
});

describe('the scopes of whoever woke the queue', () => {
  const scopes = () => ({
    run: getAutonomousRunId(), dry: isInDryScope(), turn: currentTurnStopSignal(), stopped: currentRunStopSignal()?.aborted,
  });
  const NONE = { run: null, dry: false, turn: undefined, stopped: false };

  it('do not reach a job started from a stopped reply, in a dry scope, under a run id', async () => {
    const { chatId } = await newRoom();
    let seen: unknown;
    let caller: unknown;
    work = async () => {
      seen = scopes();
      await getRepositories().chats.update(chatId, { title: 'Written' });
    };
    const job = { id: randomUUID(), type: 'HISTORY_SWEEP', payload: {}, attempts: 1 } as unknown as BackgroundJob;
    const queue = { recordEnd: jest.fn(async () => undefined), fail: jest.fn(async () => undefined), wake: jest.fn() };

    await runWithTurnControl(chatId, async () => {
      await stopActiveTurns(chatId);
      await runWithAutonomousRunId('run-of-the-caller', () => runDry('a bid', async () => {
        caller = scopes();
        startServerJob(job, queue);
      }));
    });
    await until('the end', () => !hasServerJobs());

    expect(caller).toMatchObject({ run: 'run-of-the-caller', dry: true, turn: { aborted: true } });
    expect(seen).toEqual(NONE);
    expect((await getRepositories().chats.findById(chatId))?.title).toBe('Written');
    expect(queue.recordEnd).toHaveBeenCalledWith(job, { kind: 'done' });
  });

  it('do not reach it when the processor itself was started inside them', async () => {
    let seen: unknown;
    work = async () => { seen = scopes(); };
    const id = await runWithAutonomousRunId('run-of-the-caller', () => askSweep());
    await until('the completion', () => statusOf(id) === 'COMPLETED');
    expect(seen).toEqual(NONE);
  });
});

describe('the slots', () => {
  it('are two for rooms and one for everything else, and a job that waited starts when one is free', async () => {
    const turns = [await askTurn(), await askTurn(), await askTurn()];
    const sweeps = [await askSweep(), await askSweep()];
    await started(turns[1]);
    await started(sweeps[0]);
    await nothingMoreStarts();
    expect(beganIds().sort()).toEqual([turns[0], turns[1], sweeps[0]].sort());
    expect([row(turns[2]), row(sweeps[1])]).toEqual(Array(2).fill({ status: 'PENDING', attempts: 0, lastError: null }));

    letGo.get(turns[0])!();
    await started(turns[2]);
    expect(beganIds()).not.toContain(sweeps[1]);
    letGo.get(sweeps[0])!();
    await started(sweeps[1]);
  });

  it('of the child are its own: with it full the server starts its jobs', async () => {
    const titles = [];
    for (let i = 0; i < 5; i++) titles.push(await askTitle());
    await until('a full child', () => sentToChild.length === 4);
    await started(await askSweep());
    await started(await askTurn());
    expect(sentToChild).toHaveLength(4);
    expect(statusOf(titles[4])).toBe('PENDING');
  });

  it('of the server are its own: with both pools full the child gets its jobs', async () => {
    for (let i = 0; i < 3; i++) await askTurn();
    for (let i = 0; i < 2; i++) await askSweep();
    await until('full pools', () => begun.length === 3);
    const title = await askTitle();
    await until('the title', () => sentToChild.some(job => job.id === title));
    expect(begun).toHaveLength(3);
  });

  it('do not let two jobs of one subject run side by side', async () => {
    const room = await newRoom();
    const first = await askTurn(room);
    await started(first);
    const second = await askTurn(room);
    await nothingMoreStarts();
    expect(beganIds()).toEqual([first]);
    letGo.get(first)!();
    await started(second);
  });
});

describe('the child\'s end', () => {
  it('unasked hands back its own jobs only', async () => {
    const sweep = await askSweep();
    const title = await askTitle();
    await started(sweep);
    await until('the title', () => sentToChild.length === 1);
    // Code 0, unasked: handed back as after any crash, with no respawn to wait for.
    childGoes(0);
    await until('the hand-back', () => statusOf(title) === 'FAILED');
    expect(statusOf(sweep)).toBe('PROCESSING');
    letGo.get(sweep)!();
    await until('the completion', () => statusOf(sweep) === 'COMPLETED');
  });

  it('by a restart for a code change neither waits for the server\'s jobs nor stops them', async () => {
    const sweep = await askSweep();
    await started(sweep);
    await restartJobChildForCodeChange('lib/x.ts');
    expect(mockFork).toHaveBeenCalled();
    expect(child).not.toBeNull();
    expect(row(sweep)).toMatchObject({ status: 'PROCESSING', attempts: 1 });
    letGo.get(sweep)!();
    await until('the completion', () => statusOf(sweep) === 'COMPLETED');
  });
});

describe('a lock', () => {
  it('stops a job, whose room is left paused, and starts none until the unlock', async () => {
    work = () => untilRunStopped(() => new Promise<void>(() => undefined));
    const room = await newRoom();
    const turn = await askTurn(room);
    await started(turn);

    await stopRunsForLock();
    const waiting = await askSweep();
    expect(await suspendProcessor('lock')).toBe(true);
    expect(row(turn)).toMatchObject({ status: 'DEAD', lastError: 'Quilltap was locked, so this was stopped.' });
    expect((await getRepositories().chats.findById(room.chatId))?.runState).toBe('paused');
    expect(row(waiting)).toMatchObject({ status: 'PENDING', attempts: 0 });

    allowRunsAfterUnlock();
    resumeProcessor('lock');
    await started(waiting);
    // It waits for a stop like the other, and gets the one of the clean-up.
    await stopProcessor();
  });

  it('claims nothing for the server while it is on its way', async () => {
    ensureProcessorRunning();
    expect(holdRunsForLock()).toEqual({ ok: true });
    const sweep = await askSweep();
    const title = await askTitle();
    await until('the title', () => sentToChild.some(job => job.id === title));
    expect(row(sweep)).toMatchObject({ status: 'PENDING', attempts: 0 });
  });

  it('that comes between the claim and the start costs the job no attempt', async () => {
    const jobs = getRepositories().backgroundJobs;
    const claim = jobs.claimNextJob.bind(jobs);
    const spy = jest.spyOn(jobs, 'claimNextJob').mockImplementation(async rules => {
      const job = await claim(rules);
      if (job) holdRunsForLock();
      return job;
    });
    try {
      const turn = await askTurn();
      await until('the claim', () => spy.mock.calls.length > 0);
      await until('the return', () => !hasServerJobs() && statusOf(turn) === 'PENDING');
      expect(row(turn)).toEqual({ status: 'PENDING', attempts: 0, lastError: null });
      expect(begun).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('a stop', () => {
  it.each([
    ['a shutdown', () => drainJobChildForShutdown(), 'Quilltap shut down before the job finished'],
    ['Stop Queue', () => stopProcessor(), 'The Tasks Queue was stopped before the job finished'],
    ['a suspension', () => suspendProcessor('restore:one'), 'Background jobs were stopped before the job finished'],
  ])('by %s lets a job finish, and hands back one that does not', async (_name, stop, reason) => {
    const sweep = await askSweep();
    const room = await newRoom();
    const turn = await askTurn(room);
    await started(sweep);
    await started(turn);
    const stopping = stop();
    await pause(30);
    letGo.get(sweep)!();
    await stopping;

    expect(statusOf(sweep)).toBe('COMPLETED');
    expect(row(turn)).toMatchObject({ status: 'DEAD', attempts: 1, lastError: reason });
    expect((await getRepositories().chats.findById(room.chatId))?.runState).toBe('paused');

    // Its handler ends after all, and changes nothing.
    letGo.get(turn)!();
    await until('the end of the handler', () => !hasServerJobs());
    expect(row(turn)).toMatchObject({ status: 'DEAD', lastError: reason });
  });

  it('gives a job that heeds it the reason of the stop', async () => {
    work = () => untilRunStopped(() => new Promise<void>(() => undefined));
    const sweep = await askSweep();
    await started(sweep);
    await stopProcessor();
    expect(hasServerJobs()).toBe(false);
    expect(row(sweep)).toMatchObject({ status: 'FAILED', lastError: 'The Tasks Queue was stopped before the job finished' });
  });

  it('is no completion for a handler that caught it and went on with less', async () => {
    work = () => untilRunStopped(() => new Promise<void>(() => undefined)).catch(() => undefined);
    const sweep = await askSweep();
    await started(sweep);
    await stopProcessor();
    expect(statusOf(sweep)).toBe('FAILED');
  });

  it('waits for a job that was being claimed when it came', async () => {
    const jobs = getRepositories().backgroundJobs;
    const claim = jobs.claimNextJob.bind(jobs);
    let stopping: Promise<boolean> | undefined;
    const spy = jest.spyOn(jobs, 'claimNextJob').mockImplementation(async rules => {
      stopping ??= suspendProcessor('restore:one');
      return claim(rules);
    });
    try {
      const sweep = await askSweep();
      await started(sweep);
      letGo.get(sweep)!();
      expect(await stopping).toBe(true);
      expect(statusOf(sweep)).toBe('COMPLETED');
    } finally {
      spy.mockRestore();
    }
  });

  it('is over before a start gets through, so the start\'s jobs are not stopped with the others', async () => {
    const old = await askSweep();
    await started(old);
    const stopping = stopProcessor();
    const fresh = await askTurn();
    await pause(60);
    expect(beganIds()).toEqual([old]);
    await stopping;
    await started(fresh);
    expect(statusOf(fresh)).toBe('PROCESSING');
  });
});

describe('a handler that does not stop', () => {
  it('keeps a wipe from beginning, until it has ended', async () => {
    const sweep = await askSweep();
    await started(sweep);
    const wipe = jest.fn(async () => undefined);
    await expect(withJobsSuspended('delete-data', wipe)).rejects.toThrow(JobsStillRunningError);
    expect(wipe).not.toHaveBeenCalled();

    letGo.get(sweep)!();
    await until('the end of the handler', () => !hasServerJobs());
    await withJobsSuspended('delete-data', wipe);
    expect(wipe).toHaveBeenCalledTimes(1);
  });

  it('keeps its slot and its subject, so the retry does not run beside it', async () => {
    const history = randomUUID();
    const sweep = await askSweep(history);
    await started(sweep);
    await stopProcessor();
    expect(statusOf(sweep)).toBe('FAILED');
    getRawDatabase()!.prepare('UPDATE background_jobs SET scheduledAt = ? WHERE id = ?').run('2020-01-01T00:00:00.000Z', sweep);
    ensureProcessorRunning();
    const other = await askSweep();
    await nothingMoreStarts();
    expect(beganIds()).toEqual([sweep]);

    letGo.get(sweep)!();
    await until('the retry or the other', () => begun.length === 2);
    expect([sweep, other]).toContain(begun[1].id);
  });
});
