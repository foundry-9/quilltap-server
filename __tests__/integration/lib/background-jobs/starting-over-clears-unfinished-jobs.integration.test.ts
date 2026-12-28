/**
 * What starts a piece of work over first clears every job of it that has not
 * finished: also one that failed and waits for its retry, and one the operator
 * paused. Such a job would otherwise run after the fresh work and do its part a
 * second time (L076): an extraction reads its turn again and its memories are
 * counted twice, and an embedding job embeds for the profile that was replaced.
 * A re-embedding of everything that was left from before would do so for the
 * whole corpus.
 *
 * A real instance; the jobs are queued and never run.
 */

jest.unmock('@/lib/auth/session');

// The route middleware asks whether start-up is over.
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true, waitForReady: async () => true, areMigrationsComplete: () => true,
    isPepperResolved: () => true, getPhase: () => 'complete', getPepperState: () => 'resolved',
    getStructuralProblems: () => [], getStartupStop: () => null,
  },
}));
// Nothing here may claim a job: the queue is what the tests read.
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { handleEmbeddingReindexAll } from '@/lib/background-jobs/handlers/embedding-reindex';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRepositories } from '@/lib/repositories/factory';
import type { BackgroundJobStatus, BackgroundJobType } from '@/lib/schemas/types';
import { POST as memoriesPost } from '@/server/routes/v1/memories/route';

let instance: RealInstance;
const jobs = () => getRepositories().backgroundJobs;

beforeAll(async () => {
  instance = await startRealInstance('qt-starting-over');
  await getRepositories().connections.create({
    name: 'Desk', provider: 'OPENAI', modelName: 'm', parameters: {}, tags: [], isCheap: true,
  } as never);
}, 240_000);
afterAll(async () => { await instance?.stop(); });
beforeEach(() => { getRawDatabase()!.exec('DELETE FROM background_jobs'); });

/** A job as the queue holds it in `status`. One that failed is due for its retry. */
async function jobIn(status: BackgroundJobStatus, type: BackgroundJobType, payload: Record<string, unknown>): Promise<string> {
  const past = new Date(Date.now() - 1_000).toISOString();
  const attempts = status === 'DEAD' ? 3 : status === 'PENDING' || status === 'HELD' ? 0 : 1;
  return (await jobs().create({
    type, status, payload, priority: 100, attempts, maxAttempts: 3, lastError: null, scheduledAt: past,
    startedAt: attempts ? past : null, completedAt: status === 'COMPLETED' || status === 'DEAD' ? past : null,
  })).id;
}
const isThere = async (id: string) => (await jobs().findById(id)) !== null;

const turn = () => ({ chatId: randomUUID(), turnOpenerMessageId: randomUUID(), connectionProfileId: randomUUID() });
const pressRegenerateAll = () =>
  memoriesPost(new Request('http://localhost:3000/api/v1/memories?action=regenerate-all', { method: 'POST', body: '{}' }));

describe('regenerating all memories (L076)', () => {
  it.each(['PENDING', 'PROCESSING', 'FAILED', 'PAUSED'] as const)('clears the %s jobs of the last sweep', async status => {
    const ids = {
      extraction: await jobIn(status, 'MEMORY_EXTRACTION', turn()),
      chat: await jobIn(status, 'MEMORY_REGENERATE_CHAT', { chatId: randomUUID(), connectionProfileId: randomUUID() }),
      all: await jobIn(status, 'MEMORY_REGENERATE_ALL', { standardProfileId: randomUUID(), dangerousProfileId: randomUUID() }),
    };

    const res = await pressRegenerateAll();

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ isNew: true, cleared: 3 });
    for (const id of Object.values(ids)) expect(await isThere(id)).toBe(false);
    // All that is left to claim is the fresh sweep.
    expect((await jobs().claimNextJob())?.type).toBe('MEMORY_REGENERATE_ALL');
    expect(await jobs().claimNextJob()).toBeNull();
  });

  it('leaves a scene close\'s job, a finished job and other work, whatever their status', async () => {
    const kept = [
      await jobIn('FAILED', 'MEMORY_EXTRACTION', { ...turn(), pass: 'scene-close' }),
      await jobIn('PAUSED', 'MEMORY_EXTRACTION', { ...turn(), pass: 'scene-close' }),
      await jobIn('COMPLETED', 'MEMORY_EXTRACTION', turn()),
      await jobIn('DEAD', 'MEMORY_EXTRACTION', turn()),
      await jobIn('FAILED', 'TITLE_UPDATE', { chatId: randomUUID() }),
    ];

    expect(await (await pressRegenerateAll()).json()).toMatchObject({ cleared: 0 });

    for (const id of kept) expect(await isThere(id)).toBe(true);
  });
});

describe('a full re-embedding', () => {
  const newProfile = async () => (await getRepositories().embeddingProfiles.create({
    name: `Vectors ${randomUUID()}`, provider: 'OLLAMA', modelName: 'm', baseUrl: 'http://localhost:11434', isDefault: false, tags: [],
  } as never)).id;
  /** Puts a job's creation `minutes` away from now, so which came first is not a matter of milliseconds. */
  const createdAt = (id: string, minutes: number) => {
    getRawDatabase()!.prepare('UPDATE background_jobs SET "createdAt" = ? WHERE id = ?')
      .run(new Date(Date.now() + minutes * 60_000).toISOString(), id);
  };
  /** The running job of a full re-embedding, as the claimer hands it over. */
  const reindexOf = async (profileId: string, scope: 'all' | 'mismatched-dim' = 'all') =>
    (await jobs().findById(await jobIn('PROCESSING', 'EMBEDDING_REINDEX_ALL', { profileId, scope })))!;

  it.each(['PENDING', 'PROCESSING', 'FAILED', 'PAUSED', 'HELD'] as const)(
    'clears the %s embedding jobs of the profile before it',
    async status => {
      const superseded = await jobIn(status, 'EMBEDDING_GENERATE', {
        entityType: 'MEMORY', entityId: randomUUID(), profileId: randomUUID(),
      });

      await handleEmbeddingReindexAll(await reindexOf(await newProfile()));

      expect(await isThere(superseded)).toBe(false);
    },
  );

  // Run after this one, each would turn the whole corpus back to the profile before it.
  it.each(['PENDING', 'PROCESSING', 'FAILED', 'PAUSED'] as const)(
    'clears the %s whole-corpus jobs from before it',
    async status => {
      const older = [
        await jobIn(status, 'EMBEDDING_REINDEX_ALL', { profileId: randomUUID() }),
        await jobIn(status, 'EMBEDDING_REAPPLY_PROFILE', { profileId: randomUUID() }),
        await jobIn(status, 'EMBEDDING_REFIT', { profileId: randomUUID(), triggerReindex: true }),
      ];
      for (const id of older) createdAt(id, -5);

      await handleEmbeddingReindexAll(await reindexOf(await newProfile()));

      for (const id of older) expect(await isThere(id)).toBe(false);
    },
  );

  it('leaves itself, a newer request, its own profile\'s refit and a finished job', async () => {
    const profileId = await newProfile();
    const newer = [
      await jobIn('PENDING', 'EMBEDDING_REINDEX_ALL', { profileId: randomUUID() }),
      await jobIn('PAUSED', 'EMBEDDING_REAPPLY_PROFILE', { profileId: randomUUID() }),
      await jobIn('PENDING', 'EMBEDDING_REFIT', { profileId: randomUUID(), triggerReindex: true }),
    ];
    for (const id of newer) createdAt(id, 5);
    const older = [
      await jobIn('FAILED', 'EMBEDDING_REFIT', { profileId, triggerReindex: true }),
      await jobIn('DEAD', 'EMBEDDING_REINDEX_ALL', { profileId: randomUUID() }),
    ];
    for (const id of older) createdAt(id, -5);
    const itself = await reindexOf(profileId);

    await handleEmbeddingReindexAll(itself);

    for (const id of [...newer, ...older, itself.id]) expect(await isThere(id)).toBe(true);
  });

  it('of mismatched vectors only clears nothing', async () => {
    const profileId = await newProfile();
    await getRepositories().embeddingProfiles.update(profileId, { dimensions: 8 } as never);
    const older = await jobIn('PAUSED', 'EMBEDDING_REINDEX_ALL', { profileId: randomUUID() });
    createdAt(older, -5);

    await handleEmbeddingReindexAll(await reindexOf(profileId, 'mismatched-dim'));

    expect(await isThere(older)).toBe(true);
  });
});
