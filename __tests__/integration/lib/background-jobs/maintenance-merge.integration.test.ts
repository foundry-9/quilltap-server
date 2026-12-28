/**
 * A maintenance request for a character whose job is already waiting is folded
 * into that job. If the job is claimed first, the request gets a job of its
 * own: what was asked for is run, and no job is run twice.
 *
 * The queue used to be read once for a whole batch, and the waiting job
 * widened with a plain update. Queueing the first character's job wakes the
 * claimer, so a job further down the list was sent to the child with its old
 * payload before the update changed its row (L068).
 *
 * Real SQLite, the real dispatcher and the real queue; only the fork is a
 * stand-in that records what the child is sent.
 */

jest.mock('@/lib/background-jobs/processor', () => ({
  ensureProcessorRunning: jest.fn(() =>
    jest.requireActual('@/lib/background-jobs/host/job-dispatcher').dispatcherWake()),
}));
jest.mock('@/lib/background-jobs/host/processor-host', () => ({
  sendToChild: jest.fn(() => true),
  notifyChild: jest.fn(),
}));

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';

import { startRealInstance, type RealInstance } from '@/__tests__/helpers/real-instance';
import { sendToChild } from '@/lib/background-jobs/host/processor-host';
import { priorityForLane } from '@/lib/background-jobs/job-lanes';
import {
  enqueueMemoryMaintenance,
  enqueueMemoryMaintenanceMany,
  type MemoryMaintenancePayload,
} from '@/lib/background-jobs/queue-service';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRepositories } from '@/lib/repositories/factory';
import type { BackgroundJob } from '@/lib/schemas/types';

let instance: RealInstance;

beforeAll(async () => {
  instance = await startRealInstance('qt-maintenance-merge');
}, 240_000);
afterAll(async () => {
  await instance?.stop();
});

beforeEach(() => {
  getRawDatabase()!.exec('DELETE FROM background_jobs');
  jest.mocked(sendToChild).mockClear();
});
afterEach(() => {
  jest.restoreAllMocks();
  globalThis.__quilltapJobDispatcher = undefined;
});

/** The dispatcher, claiming, with `maxInFlight` slots and nothing running. */
function dispatcherRunning(maxInFlight: number): void {
  globalThis.__quilltapJobDispatcher = {
    pollTimer: null,
    stuckCheckTimer: null,
    wakeTimer: null,
    inFlight: new Map(),
    claiming: false,
    running: true,
    maxInFlight,
    applyChain: Promise.resolve(),
    postCommitWork: new Set(),
    orphansReset: true,
  };
}

/** A scheduled demotion of one character's memories, waiting. */
function waitingDemotion(characterId: string): Promise<BackgroundJob> {
  return getRepositories().backgroundJobs.create({
    type: 'MEMORY_MAINTENANCE',
    status: 'PENDING',
    payload: { characterId, reason: 'scheduled', phases: ['demote'], exemptPhases: [] },
    priority: priorityForLane('backfill'),
    attempts: 0,
    maxAttempts: 1,
    lastError: null,
    scheduledAt: new Date(Date.now() - 1_000).toISOString(),
    startedAt: null,
    completedAt: null,
  });
}

const settle = () => new Promise(resolve => setTimeout(resolve, 300));

/** The jobs of the character as the child was sent them, in order. */
const sentFor = (characterId: string): BackgroundJob[] =>
  jest.mocked(sendToChild).mock.calls
    .flatMap(([msg]) => (msg.type === 'job' ? [msg.job] : []))
    .filter(job => (job.payload as unknown as MemoryMaintenancePayload).characterId === characterId);

/** What will have run for the character: what the child was sent, and what still waits. */
async function workFor(characterId: string): Promise<MemoryMaintenancePayload[]> {
  const waiting = await getRepositories().backgroundJobs.findAbsorbers('MEMORY_MAINTENANCE', ['PENDING']);
  return [...sentFor(characterId), ...waiting]
    .map(job => job.payload as unknown as MemoryMaintenancePayload)
    .filter(payload => payload.characterId === characterId);
}

const request: Omit<MemoryMaintenancePayload, 'characterId'> = { reason: 'manual', phases: ['consolidate'] };

describe('a maintenance request folded into a waiting job (L068)', () => {
  it.each([0, 1, 5, 20])('is run although a slot is free, with %i other characters first', async others => {
    const character = randomUUID();
    const waiting = await waitingDemotion(character);
    dispatcherRunning(4);

    const ids = await enqueueMemoryMaintenanceMany(
      [...Array.from({ length: others }, () => randomUUID()), character],
      request,
    );
    await settle();

    const work = await workFor(character);
    expect(work.some(payload => payload.phases?.includes('consolidate') && payload.exemptPhases?.includes('consolidate'))).toBe(true);
    expect(work.some(payload => payload.phases?.includes('demote'))).toBe(true);
    // No job is sent twice.
    const sent = sentFor(character).map(job => job.id);
    expect(new Set(sent).size).toBe(sent.length);
    // The id answered is of the job that does what was asked.
    const answering = (await Promise.all(ids.map(id => getRepositories().backgroundJobs.findById(id))))
      .map(job => job?.payload as unknown as MemoryMaintenancePayload)
      .find(payload => payload.characterId === character);
    expect(answering?.phases).toContain('consolidate');
    // A job that was sent keeps, on its row, the payload it was sent with.
    const row = await getRepositories().backgroundJobs.findById(waiting.id);
    const sentWaiting = sentFor(character).find(job => job.id === waiting.id);
    if (sentWaiting) expect(row?.payload).toEqual(sentWaiting.payload);
  });

  it('gets a job of its own when the waiting one is claimed between the read and the write', async () => {
    const character = randomUUID();
    const waiting = await waitingDemotion(character);
    const jobs = getRepositories().backgroundJobs;
    const read = jobs.findAbsorbers.bind(jobs);
    jest.spyOn(jobs, 'findAbsorbers').mockImplementationOnce(async (...args) => {
      const found = await read(...args);
      await jobs.claimNextJob();
      return found;
    });

    const id = await enqueueMemoryMaintenance({ characterId: character, ...request });

    expect(id).not.toBe(waiting.id);
    const claimed = await jobs.findById(waiting.id);
    expect(claimed).toMatchObject({ status: 'PROCESSING', attempts: 1, payload: { phases: ['demote'] } });
    expect(await jobs.findById(id)).toMatchObject({
      status: 'PENDING',
      maxAttempts: 1,
      payload: { characterId: character, phases: ['consolidate'], exemptPhases: ['consolidate'] },
    });
  });

  it('widens the one waiting job when nothing can claim it, and leaves other characters alone', async () => {
    const character = randomUUID();
    const waiting = await waitingDemotion(character);
    const other = await waitingDemotion(randomUUID());

    expect(await enqueueMemoryMaintenanceMany([character, character], request)).toEqual([waiting.id]);

    expect((await getRepositories().backgroundJobs.findById(waiting.id))?.payload).toMatchObject({
      reason: 'manual', phases: ['demote', 'consolidate'], exemptPhases: ['consolidate'],
    });
    expect((await getRepositories().backgroundJobs.findById(other.id))?.payload).toEqual(other.payload);
    expect(await getRepositories().backgroundJobs.findAbsorbers('MEMORY_MAINTENANCE', ['PENDING'])).toHaveLength(2);
  });
});
