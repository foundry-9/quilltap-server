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
import { flushPendingWrites, getChildRepositoriesProxy, runWithJobScope } from '@/lib/background-jobs/child/child-repositories-proxy';
import { handleEmbeddingReapplyProfile } from '@/lib/background-jobs/handlers/embedding-reapply-profile';
import { handleEmbeddingRefit } from '@/lib/background-jobs/handlers/embedding-refit';
import { handleEmbeddingReindexAll } from '@/lib/background-jobs/handlers/embedding-reindex';
import { applyWritesUnsafe } from '@/lib/background-jobs/host/job-dispatcher';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { syncHelpDocs } from '@/lib/help/help-doc-sync';
import { getRepositories, provideChildRepositories, _resetRepositoriesForTesting } from '@/lib/repositories/factory';
import type { BackgroundJob, BackgroundJobStatus, BackgroundJobType } from '@/lib/schemas/types';
import { POST as embeddingProfilePost } from '@/server/routes/v1/embedding-profiles/[id]/route';
import { POST as memoriesPost } from '@/server/routes/v1/memories/route';
import { POST as systemJobsPost } from '@/server/routes/v1/system/jobs/route';

let instance: RealInstance;
const jobs = () => getRepositories().backgroundJobs;

beforeAll(async () => {
  provideChildRepositories(getChildRepositoriesProxy);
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

  describe('in the job child, whose writes land after its reads (L422)', () => {
    const makeStore = async () => (await getRepositories().docMountPoints.create({
      name: `Shelf ${randomUUID()}`, basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [],
      enabled: true, lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
      fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
    } as never)).id;
    const storeChunk = async (mountPointId: string, name: string) => {
      const { link } = (await getRepositories().docMountFileLinks.linkDocumentContent({
        mountPointId, relativePath: name, fileName: name, folderId: null, fileType: 'markdown',
        content: `The ${name} is dry.`, contentSha256: randomUUID().replace(/-/g, '').repeat(2),
        plainTextLength: 20, fileSizeBytes: 20, lastModified: new Date().toISOString(),
      } as never)) as { link: { id: string } };
      await getRepositories().docMountChunks.replaceForLink(link.id, mountPointId, [{ chunkIndex: 0, content: 'The hold is dry.', tokenCount: 5, headingContext: null }]);
      return (await getRepositories().docMountChunks.findUnembeddedByMountPointId(mountPointId)).find(chunk => chunk.linkId === link.id)!.id;
    };
    const conversationChunk = async (chatId: string, interchangeIndex: number) => (await getRepositories().conversationChunks.upsert({
      chatId, interchangeIndex, content: 'We counted the lamps.', participantNames: [], messageIds: [randomUUID()],
    } as never)).id;
    const embeds = (entityType: string, entityId: string, profileId: string, status: BackgroundJobStatus = 'PENDING') =>
      jobIn(status, 'EMBEDDING_GENERATE', { entityType, entityId, profileId });
    /** The embedding jobs that wait for one row. */
    const jobsFor = async (entityId: string) => (await jobs().findAbsorbers('EMBEDDING_GENERATE', ['PENDING', 'HELD'], { payloadField: 'entityId', payloadValue: entityId }));

    /** Run the handler as the child does, `meanwhile` between its last read and the commit. */
    async function reindexInChild(job: BackgroundJob, meanwhile: () => Promise<void>) {
      process.env.QUILLTAP_JOB_CHILD = '1';
      _resetRepositoriesForTesting();
      let writes;
      try {
        writes = await runWithJobScope(job.id, async () => {
          await handleEmbeddingReindexAll(job);
          return flushPendingWrites();
        });
      } finally {
        delete process.env.QUILLTAP_JOB_CHILD;
        _resetRepositoriesForTesting();
      }
      await meanwhile();
      await applyWritesUnsafe(job.id, structuredClone(writes), 'EMBEDDING_REINDEX_ALL');
    }

    it('leaves the jobs queued for rows it did not read, and clears those from before it', async () => {
      const profileId = await newProfile();
      const store = await makeStore();
      const chatId = (await getRepositories().chats.create({ title: 'The long watch', participants: [] } as never)).id;
      const superseded = await Promise.all((['PENDING', 'FAILED', 'PAUSED', 'HELD', 'PROCESSING'] as const)
        .map(status => embeds('MEMORY', randomUUID(), profileId, status)));
      for (const id of superseded) createdAt(id, -5);
      const added: string[] = [];

      await reindexInChild(await reindexOf(profileId), async () => {
        const chunk = await storeChunk(store, 'hold.md');
        const talk = await conversationChunk(chatId, 0);
        added.push(await embeds('MOUNT_CHUNK', chunk, profileId), await embeds('CONVERSATION_CHUNK', talk, profileId));
      });

      for (const id of added) expect(await isThere(id)).toBe(true);
      for (const id of superseded) expect(await isThere(id)).toBe(false);
    });

    it('leaves a row queued while the job waited one job, whether or not it was read', async () => {
      const profileId = await newProfile();
      const store = await makeStore();
      const job = await reindexOf(profileId);
      createdAt(job.id, -1);
      const read = await storeChunk(store, 'deck.md');
      await embeds('MOUNT_CHUNK', read, profileId);
      // Of a memory whose row the job's reads do not find.
      const unread = randomUUID();
      await embeds('MEMORY', unread, profileId);

      await reindexInChild((await jobs().findById(job.id))!, async () => {});

      expect(await jobsFor(read)).toHaveLength(1);
      expect(await jobsFor(unread)).toHaveLength(1);
    });

    it('clears what a re-embedding for the profile before it queued after this one was asked for', async () => {
      const replaced = await newProfile();
      const profileId = await newProfile();
      const job = await reindexOf(profileId);
      const late = await embeds('MEMORY', randomUUID(), replaced);
      createdAt(late, 5);

      await reindexInChild(job, async () => {});

      expect(await isThere(late)).toBe(false);
    });

    it.each(['all', 'mismatched-dim'] as const)('changes nothing when another profile became the default before it committed (%s)', async scope => {
      const replaced = await newProfile();
      await getRepositories().embeddingProfiles.update(replaced, { dimensions: 8 } as never);
      const store = await makeStore();
      const read = await storeChunk(store, 'keel.md');
      const job = await reindexOf(replaced, scope);
      let current = '';
      const newer: string[] = [];

      // The re-embedding for the new default was quicker, and queued the row that this one read as well.
      await reindexInChild(job, async () => {
        current = await newProfile();
        newer.push(await embeds('MOUNT_CHUNK', read, current), await embeds('MEMORY', randomUUID(), current));
      }).catch(() => undefined);

      for (const id of newer) expect(await isThere(id)).toBe(true);
      expect((await jobsFor(read)).map(({ payload }) => (payload as { profileId: string }).profileId)).toEqual([current]);
      // Its next attempt finds that it is not wanted, and ends.
      await reindexInChild(job, async () => {});
      expect((await jobs().findAbsorbers('EMBEDDING_GENERATE', ['PENDING', 'HELD'])).map(one => one.id).sort()).toEqual([...newer].sort());
    });

    it('marks as pending what it embeds again, and not what was added and embedded meanwhile', async () => {
      const profileId = await newProfile();
      const { embeddingStatus, memories } = getRepositories();
      const old = (await memories.create({
        characterId: randomUUID(), content: 'The kettle is on the hob.', summary: 'A kettle', keywords: [], tags: [],
        importance: 0.5, source: 'MANUAL', reinforcementCount: 1, relatedMemoryIds: [], reinforcedImportance: 0.5,
      } as never)).id;
      const added = randomUUID();
      const statusOf = (entityId: string) =>
        getRawDatabase()!.prepare('SELECT status FROM embedding_status WHERE "entityId" = ?').get(entityId);
      await embeddingStatus.markAsEmbedded('MEMORY', old, profileId);
      getRawDatabase()!.prepare('UPDATE embedding_status SET "updatedAt" = ? WHERE "entityId" = ?')
        .run(new Date(Date.now() - 300_000).toISOString(), old);

      await reindexInChild(await reindexOf(profileId), async () => {
        await embeddingStatus.markAsEmbedded('MEMORY', added, profileId);
      });

      expect([statusOf(old), statusOf(added)]).toEqual([{ status: 'PENDING' }, { status: 'EMBEDDED' }]);
    });

    it('clears the vectors of the help pages it read, and not those of a page added meanwhile', async () => {
      const profileId = await newProfile();
      const { helpDocs, helpDocChunks } = getRepositories();
      const embeddedPage = async (path: string) => {
        const page = await helpDocs.create({ title: 'Signals', path, url: '/signals', content: 'Two short, one long.', contentHash: randomUUID() } as never);
        await helpDocs.updateEmbedding(page.id, new Float32Array([1, 0]));
        await helpDocChunks.replaceForDoc(page.id, [{ chunkIndex: 0, heading: null, content: 'Two short, one long.' }]);
        await helpDocChunks.updateEmbedding((await helpDocChunks.findByDocId(page.id))[0].id, new Float32Array([1, 0]));
        return page.id;
      };
      const vectorsOf = async (id: string) =>
        [(await helpDocs.findById(id))?.embedding?.length ?? 0, (await helpDocChunks.findByDocId(id))[0]?.embedding?.length ?? 0];
      // The re-embedding puts the pages in first, and removes one that no file is behind.
      await syncHelpDocs();
      const known = (await helpDocs.findAll())[0].id;
      await helpDocs.updateEmbedding(known, new Float32Array([1, 0]));
      await helpDocChunks.updateEmbedding((await helpDocChunks.findByDocId(known))[0].id, new Float32Array([1, 0]));
      expect(await vectorsOf(known)).toEqual([2, 2]);
      let added = '';

      await reindexInChild(await reindexOf(profileId), async () => { added = await embeddedPage(`help/${randomUUID()}.md`); });

      expect(await vectorsOf(known)).toEqual([0, 0]);
      expect(await vectorsOf(added)).toEqual([2, 2]);
    });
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
