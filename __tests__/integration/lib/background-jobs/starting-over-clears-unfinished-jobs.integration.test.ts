/**
 * What starts a piece of work over first clears every job of it that has not
 * finished: also one that failed and waits for its retry, and one the operator
 * paused. Such a job would otherwise run after the fresh work and do its part a
 * second time (L076): an extraction reads its turn again and its memories are
 * counted twice, and an embedding job embeds for the profile that was replaced.
 * A re-embedding of everything that was left from before would do so for the
 * whole corpus, so work on the whole corpus runs only for the default profile
 * (L364).
 *
 * A real instance; the jobs are queued and never run.
 */

jest.unmock('@/lib/auth/session');
jest.unmock('@/lib/embedding/embedding-service');

// The route middleware asks whether start-up is over.
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true, waitForReady: async () => true, areMigrationsComplete: () => true,
    isPepperResolved: () => true, getPhase: () => 'complete', getPepperState: () => 'resolved',
    getStructuralProblems: () => [], getStartupStop: () => null,
  },
}));
// ESM only, and reached through the profile routes' imports.
jest.mock('fontkit', () => ({}));
// Nothing here may claim a job: the queue is what the tests read.
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { handleEmbeddingReapplyProfile } from '@/lib/background-jobs/handlers/embedding-reapply-profile';
import { handleEmbeddingRefit } from '@/lib/background-jobs/handlers/embedding-refit';
import { handleEmbeddingReindexAll } from '@/lib/background-jobs/handlers/embedding-reindex';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRepositories } from '@/lib/repositories/factory';
import type { BackgroundJobStatus, BackgroundJobType } from '@/lib/schemas/types';
import { POST as embeddingProfilePost } from '@/server/routes/v1/embedding-profiles/[id]/route';
import { POST as memoriesPost } from '@/server/routes/v1/memories/route';
import { POST as systemJobsPost } from '@/server/routes/v1/system/jobs/route';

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
  /** A new profile, made the default: a re-embedding runs for no other. */
  const newProfile = async (provider = 'OLLAMA') => {
    const { id } = await getRepositories().embeddingProfiles.create({
      name: `Vectors ${randomUUID()}`, provider, modelName: 'm', baseUrl: 'http://localhost:11434', isDefault: true, tags: [],
    } as never);
    await getRepositories().embeddingProfiles.makeDefault(id);
    return id;
  };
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

  describe('for a profile that is no longer the default (L364)', () => {
    const whole = async (id: string) => (await jobs().findById(id))!;

    beforeEach(async () => {
      jest.restoreAllMocks();
      getRawDatabase()!.exec('DELETE FROM memories');
    });
    afterEach(() => { jest.restoreAllMocks(); });

    /** One memory with a vector, so there is something to fit, to clear and to queue. */
    async function oneMemory(): Promise<string> {
      return (await getRepositories().memories.create({
        characterId: randomUUID(), content: 'The kettle is on the hob.', summary: 'A kettle', keywords: [], tags: [],
        importance: 0.5, source: 'MANUAL', embedding: [1, 0, 0, 0], reinforcementCount: 1, relatedMemoryIds: [], reinforcedImportance: 0.5,
      } as never)).id;
    }

    /** What the read answers when the table cannot be read, as the repository has it: null, or a throw in the strict scope. */
    function defaultCannotBeRead(): void {
      const profiles = getRepositories().embeddingProfiles as unknown as { findOneByFilter(filter: unknown): Promise<unknown>; getCollection(): Promise<{ findOne: unknown }> };
      const collection = profiles.getCollection.bind(profiles);
      jest.spyOn(profiles, 'getCollection').mockImplementation(async () => {
        const real = await collection();
        return new Proxy(real, {
          get(target, key) {
            if (key === 'findOne') {
              return async (filter: Record<string, unknown>) => {
                if ('isDefault' in filter) throw new Error('disk I/O error');
                return (target.findOne as (f: unknown) => Promise<unknown>).call(target, filter);
              };
            }
            const value = Reflect.get(target, key);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
      });
    }

    it.each(['PENDING', 'FAILED', 'PAUSED'] as const)(
      'a reindex takes no effect, and the new default\'s %s one stays',
      async status => {
        const replaced = await newProfile();
        const current = await newProfile();
        await oneMemory();
        const wanted = await jobIn(status, 'EMBEDDING_REINDEX_ALL', { profileId: current });
        createdAt(wanted, -5);
        const embedding = await jobIn('PENDING', 'EMBEDDING_GENERATE', { entityType: 'MEMORY', entityId: randomUUID(), profileId: current });
        const job = await reindexOf(replaced);
        const before = await jobs().findAll();

        await handleEmbeddingReindexAll(job);

        expect(await isThere(wanted)).toBe(true);
        expect(await isThere(embedding)).toBe(true);
        expect((await jobs().findAll()).map(one => one.id).sort()).toEqual(before.map(one => one.id).sort());
      },
    );

    it('a reindex of mismatched vectors queues nothing', async () => {
      const replaced = await newProfile();
      await getRepositories().embeddingProfiles.update(replaced, { dimensions: 8 } as never);
      await newProfile();
      await oneMemory();

      await handleEmbeddingReindexAll(await reindexOf(replaced, 'mismatched-dim'));

      expect(await jobs().findAbsorbers('EMBEDDING_GENERATE', ['PENDING', 'HELD'])).toEqual([]);
    });

    it('a refit keeps its vocabulary and queues no reindex', async () => {
      const replaced = await newProfile('BUILTIN');
      await oneMemory();
      // The default changes while the refit fits.
      const vocabularies = getRepositories().tfidfVocabularies;
      const save = vocabularies.upsertByProfileId.bind(vocabularies);
      jest.spyOn(vocabularies, 'upsertByProfileId').mockImplementationOnce(async (...args) => {
        await newProfile();
        return save(...args);
      });

      await handleEmbeddingRefit(await whole(await jobIn('PROCESSING', 'EMBEDDING_REFIT', { profileId: replaced, triggerReindex: true })));

      expect(await vocabularies.findByProfileId(replaced)).not.toBeNull();
      expect(await jobs().findAbsorbers('EMBEDDING_REINDEX_ALL', ['PENDING'])).toEqual([]);
    });

    it('a refit whose profile is still the default queues a reindex, which runs; one the default leaves first does not', async () => {
      const profileId = await newProfile('BUILTIN');
      const memoryId = await oneMemory();
      const refit = async () => {
        getRawDatabase()!.exec('DELETE FROM background_jobs');
        await handleEmbeddingRefit(await whole(await jobIn('PROCESSING', 'EMBEDDING_REFIT', { profileId, triggerReindex: true })));
        const [queued] = await jobs().findAbsorbers('EMBEDDING_REINDEX_ALL', ['PENDING']);
        expect(queued.payload).toEqual({ profileId });
        return queued;
      };
      const embeds = async () => (await jobs().findAbsorbers('EMBEDDING_GENERATE', ['PENDING', 'HELD']))
        .map(job => (job.payload as { entityId: string }).entityId);

      await handleEmbeddingReindexAll(await refit());
      expect(await embeds()).toContain(memoryId);

      const late = await refit();
      await newProfile();
      await handleEmbeddingReindexAll(late);
      expect(await embeds()).toEqual([]);
    });

    it('a default that cannot be read fails the job, with nothing cleared or queued', async () => {
      const profileId = await newProfile('BUILTIN');
      await oneMemory();
      const reindex = await reindexOf(profileId);
      const embedding = await jobIn('PENDING', 'EMBEDDING_GENERATE', { entityType: 'MEMORY', entityId: randomUUID(), profileId });
      const refit = await whole(await jobIn('PROCESSING', 'EMBEDDING_REFIT', { profileId, triggerReindex: true }));
      defaultCannotBeRead();

      await expect(handleEmbeddingReindexAll(reindex)).rejects.toThrow('disk I/O error');
      await expect(handleEmbeddingRefit(refit)).rejects.toThrow('disk I/O error');

      expect(await isThere(embedding)).toBe(true);
      expect(await jobs().findAbsorbers('EMBEDDING_REINDEX_ALL', ['PENDING'])).toEqual([]);
    });

    it('a re-apply does not cut the vectors to its size', async () => {
      const replaced = await newProfile();
      await getRepositories().embeddingProfiles.update(replaced, { truncateToDimensions: 2 } as never);
      await newProfile();
      const memoryId = await oneMemory();

      await handleEmbeddingReapplyProfile(await whole(await jobIn('PROCESSING', 'EMBEDDING_REAPPLY_PROFILE', { profileId: replaced })));

      expect((await getRepositories().memories.findById(memoryId))?.embedding).toHaveLength(4);
    });

    describe('asked for by hand', () => {
      const press = async (id: string, action: string, body?: unknown) => {
        const res = await embeddingProfilePost(
          new Request(`http://localhost:3000/api/v1/embedding-profiles/${id}?action=${action}`, { method: 'POST', body: body ? JSON.stringify(body) : undefined }),
          { params: Promise.resolve({ id }) },
        );
        return { status: res.status, body: await res.json() };
      };
      const queuedJobs = async () => (await jobs().findAll()).length;

      it.each([
        ['reindex', undefined],
        ['reindex', { scope: 'mismatched-dim' }],
        ['reapply', undefined],
      ])('%s %j is refused, and says why', async (action, body) => {
        const replaced = await newProfile();
        await getRepositories().embeddingProfiles.update(replaced, { dimensions: 8, truncateToDimensions: 4 } as never);
        await newProfile();

        const answer = await press(replaced, action, body);

        expect(answer).toMatchObject({ status: 400, body: { error: expect.stringContaining('not the default') } });
        expect(await queuedJobs()).toBe(0);
      });

      it.each([
        ['reindex', undefined, 'EMBEDDING_REINDEX_ALL', { scope: 'all', invalidatedCount: 0 }],
        ['reindex', { scope: 'mismatched-dim' }, 'EMBEDDING_REINDEX_ALL', { scope: 'mismatched-dim' }],
        ['reapply', undefined, 'EMBEDDING_REAPPLY_PROFILE', { targetDimensions: 4 }],
      ] as const)('%s %j is queued for the default', async (action, body, type, says) => {
        const profileId = await newProfile();
        await getRepositories().embeddingProfiles.update(profileId, { dimensions: 8, truncateToDimensions: 4 } as never);

        expect(await press(profileId, action, body)).toMatchObject({ status: 200, body: says });

        expect((await jobs().findAll()).map(job => [job.type, job.payload])).toEqual([[type, expect.objectContaining({ profileId })]]);
      });

      it('refit is queued, and says that nothing is re-embedded; the default\'s says nothing of it', async () => {
        const replaced = await newProfile('BUILTIN');
        expect((await press(replaced, 'refit')).body.message).toBe('Vocabulary refit job enqueued');
        await newProfile();
        const answer = await press(replaced, 'refit');
        expect(answer.status).toBe(200);
        expect(answer.body.message).toMatch(/not the default.*only its vocabulary/);
        expect(await queuedJobs()).toBe(2);
      });

      it.each(['EMBEDDING_REINDEX_ALL', 'EMBEDDING_REAPPLY_PROFILE'])('the jobs route refuses %s', async type => {
        const replaced = await newProfile();
        const current = await newProfile();
        const start = (profileId: string) => systemJobsPost(
          new Request('http://localhost:3000/api/v1/system/jobs', { method: 'POST', body: JSON.stringify({ type, payload: { profileId } }) }),
        );

        const refused = await start(replaced);
        expect(refused.status).toBe(400);
        expect((await refused.json()).error).toContain('not the default');
        expect(await queuedJobs()).toBe(0);
        expect((await start(current)).status).toBe(201);
      });
    });
  });
});
