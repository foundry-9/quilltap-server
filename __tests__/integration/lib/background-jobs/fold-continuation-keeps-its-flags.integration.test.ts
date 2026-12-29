/**
 * A regenerate's fold catch-up runs whatever the chat is doing (`ignoreIdle`)
 * and outside the hourly extraction limit (`backfill`), and each continuation
 * carries both on. One that met a waiting continuation of the daily sweep at
 * the same cursor was absorbed by it and lost them: the rest of the backlog was
 * then skipped while the chat was in use, or held back by the limit.
 *
 * Real SQLite; the jobs are queued and never claimed by a processor.
 */

jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';

import { startRealInstance, type RealInstance } from '@/__tests__/helpers/real-instance';
import { enqueueMemoryExtraction } from '@/lib/background-jobs/queue-service';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRepositories } from '@/lib/repositories/factory';

let instance: RealInstance;
const jobs = () => getRepositories().backgroundJobs;

beforeAll(async () => {
  instance = await startRealInstance('qt-fold-flags');
}, 240_000);
afterAll(async () => { await instance?.stop(); });
beforeEach(() => { getRawDatabase()!.exec('DELETE FROM background_jobs'); });

const SWEEPS_PROFILE = randomUUID();
const REGENERATES_PROFILE = randomUUID();
const FLAGS = { ignoreIdle: true, backfill: true };

const waitingPayloads = async () => (await jobs().findAbsorbers('MEMORY_EXTRACTION', ['PENDING'])).map(job => job.payload);

describe.each(['other-fold', 'episode-fold'] as const)('two continuations of %s at one cursor', pass => {
  const chatId = randomUUID();
  const cursor = randomUUID();
  const continuation = (connectionProfileId: string) => ({
    chatId, turnOpenerMessageId: null, extractionAnchorMessageId: null, connectionProfileId, pass, cursor,
  });

  it('the waiting one gains both flags from the regenerate\'s, and keeps its own profile', async () => {
    await enqueueMemoryExtraction(continuation(SWEEPS_PROFILE), { keepWaitingPayload: true });
    await enqueueMemoryExtraction({ ...continuation(REGENERATES_PROFILE), ...FLAGS }, { keepWaitingPayload: true });

    expect(await waitingPayloads()).toEqual([{ ...continuation(SWEEPS_PROFILE), ...FLAGS }]);
  });

  it.each(['ignoreIdle', 'backfill'] as const)('it gains %s alone too', async flag => {
    await enqueueMemoryExtraction(continuation(SWEEPS_PROFILE), { keepWaitingPayload: true });
    await enqueueMemoryExtraction({ ...continuation(SWEEPS_PROFILE), [flag]: true }, { keepWaitingPayload: true });

    expect(await waitingPayloads()).toEqual([{ ...continuation(SWEEPS_PROFILE), [flag]: true }]);
  });

  it('a request that is not a job\'s own gives it the flags and the profile', async () => {
    await enqueueMemoryExtraction(continuation(SWEEPS_PROFILE));
    await enqueueMemoryExtraction({ ...continuation(REGENERATES_PROFILE), ...FLAGS });

    expect(await waitingPayloads()).toEqual([{ ...continuation(REGENERATES_PROFILE), ...FLAGS }]);
  });

  it.each([{ keepWaitingPayload: true }, {}])('the regenerate\'s own never loses them to the sweep\'s (%o)', async options => {
    await enqueueMemoryExtraction({ ...continuation(SWEEPS_PROFILE), ...FLAGS }, options);
    await enqueueMemoryExtraction(continuation(SWEEPS_PROFILE), options);

    expect(await waitingPayloads()).toEqual([{ ...continuation(SWEEPS_PROFILE), ...FLAGS }]);
  });
});

it('a waiting turn job keeps its own backfill', async () => {
  const turn = {
    chatId: randomUUID(), turnOpenerMessageId: randomUUID(), extractionAnchorMessageId: null, connectionProfileId: SWEEPS_PROFILE,
  };
  await enqueueMemoryExtraction(turn);
  await enqueueMemoryExtraction({ ...turn, backfill: true });

  expect(await waitingPayloads()).toEqual([turn]);
});
