/**
 * A document chunk that was left without a vector is queued for one again at a
 * start and once a day, also when nothing writes to its store (refactor 5.1,
 * S9.P6, L176). A real instance, and the phases a start runs. The jobs are
 * queued and never run.
 */

jest.unmock('@/lib/file-storage/character-vault-bridge');
// Nothing here may claim a job: the queue is what the tests read.
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
// No provider plugin is loaded, and a profile whose plugin is missing counts as one without its key.
jest.mock('@/lib/embedding/profile-key', () => ({
  ...jest.requireActual('@/lib/embedding/profile-key'), embeddingProfileLacksKey: jest.fn(async () => false),
}));
// The provider: never called for real.
jest.mock('@/lib/embedding/embedding-service', () => ({
  ...jest.requireActual('@/lib/embedding/embedding-service'), generateEmbeddingForUser: jest.fn(),
}));
// Its listener is the other way to the queue. A start may not depend on it.
let mockWatcherLoaded = false;
jest.mock('@/lib/mount-index/watcher', () => {
  mockWatcherLoaded = true;
  return jest.requireActual('@/lib/mount-index/watcher');
});

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { handleEmbeddingGenerate } from '@/lib/background-jobs/handlers/embedding-generate';
import { handleEmbeddingReindexAll } from '@/lib/background-jobs/handlers/embedding-reindex';
import { LANE_PRIORITY } from '@/lib/background-jobs/job-lanes';
import { runScheduledMaintenance } from '@/lib/background-jobs/scheduled-maintenance';
import { scanStoresAfterRestore } from '@/lib/backup/restore/scan-stores';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { generateEmbeddingForUser } from '@/lib/embedding/embedding-service';
import { embeddingProfileLacksKey } from '@/lib/embedding/profile-key';
import { syncHelpDocs } from '@/lib/help/help-doc-sync';
import { logger } from '@/lib/logger';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { enqueueEmbeddingJobsForMountPoint } from '@/lib/mount-index/embedding-scheduler';
import { resumeDeferredWork, suspendDeferredWork } from '@/lib/process/deferred-work';
import { operationsOpenSince } from '@/lib/process/open-operations';
import { getRepositories } from '@/lib/repositories/factory';
import type { BackgroundJobStatus } from '@/lib/schemas/types';
import { createStartupContext, runStartupPhases } from '@/lib/startup/phases/runner';
import { SERVER_STARTUP_PHASES } from '@/lib/startup/phases/server';
import { requeueUnembeddedChunks } from '@/lib/startup/requeue-unembedded-chunks';

const TIMEOUT = 'The request timed out after 60000 ms';
const OVERSIZE = 'Oversize: 140000 chars exceeds 131072-char cap';
const PHASES = ['mount-point-scan', 'reconcile-embedding-dimensions', 'requeue-unembedded-chunks'];

let instance: RealInstance;
let profileId: string;
const folders: string[] = [];
const repos = () => getRepositories();
const index = () => getRawMountIndexDatabase()!;
const main = () => getRawDatabase()!;

const makeStore = async (patch: object = {}): Promise<string> => (await repos().docMountPoints.create({
  name: `Shelf ${randomUUID()}`, basePath: '', mountType: 'database', storeType: 'documents',
  includePatterns: [], excludePatterns: [], enabled: true,
  lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
  fileCount: 0, chunkCount: 0, totalSizeBytes: 0, ...patch,
} as never)).id;
const chunksOf = (store: string) =>
  index().prepare('SELECT id FROM doc_mount_chunks WHERE mountPointId = ? ORDER BY id').pluck().all(store) as string[];
/** A document of one chunk, which has no vector. Answers the chunk. */
async function chunkIn(store: string, frontmatter = ''): Promise<string> {
  const before = new Set(chunksOf(store));
  await writeDatabaseDocument(store, `${randomUUID()}.md`, `${frontmatter}The quay is swept at dawn. ${randomUUID()}`);
  return chunksOf(store).find((id) => !before.has(id))!;
}
const failed = (chunk: string, error: string) => repos().embeddingStatus.markAsFailed('MOUNT_CHUNK', chunk, profileId, error);
const jobsFor = (chunk: string) => main()
  .prepare("SELECT status FROM background_jobs WHERE type = 'EMBEDDING_GENERATE' AND json_extract(payload, '$.entityId') = ?")
  .pluck().all(chunk) as string[];
const jobIn = (status: BackgroundJobStatus, chunk: string) => repos().backgroundJobs.create({
  type: 'EMBEDDING_GENERATE', status, payload: { entityType: 'MOUNT_CHUNK', entityId: chunk, profileId },
  priority: 300, attempts: 1, maxAttempts: 3, lastError: null, scheduledAt: new Date().toISOString(), startedAt: null, completedAt: null,
} as never);

const pass = () => requeueUnembeddedChunks({ act: true });
/** As the clock of the status rows sees it, which counts milliseconds. */
const later = () => new Promise((resolve) => setTimeout(resolve, 3));
const queuedChunks = () => main()
  .prepare("SELECT json_extract(payload, '$.entityId') FROM background_jobs WHERE type = 'EMBEDDING_GENERATE' AND status = 'PENDING'")
  .pluck().all() as string[];
/** Every job that waits, run by the real handler until it succeeds or has no attempt left. Answers the calls to the provider. */
async function runJobs(refuses: (text: string) => boolean): Promise<number> {
  main().exec("DELETE FROM background_jobs WHERE type = 'EMBEDDING_GENERATE' AND json_extract(payload, '$.entityType') <> 'MOUNT_CHUNK'");
  jest.mocked(generateEmbeddingForUser).mockClear().mockImplementation(async (text) => {
    if (refuses(text)) throw new Error('402 Payment required: add credit to go on');
    return { embedding: new Float32Array([1, 0, 0, 0]), model: 'm', dimensions: 4, provider: 'OLLAMA' } as never;
  });
  for (const job of await repos().backgroundJobs.findAbsorbers('EMBEDDING_GENERATE', ['PENDING'])) {
    let status = 'DEAD';
    for (let attempts = 1; attempts <= job.maxAttempts && status === 'DEAD'; attempts++) {
      await handleEmbeddingGenerate({ ...job, attempts }).then(() => { status = 'COMPLETED'; }, () => undefined);
    }
    main().prepare('UPDATE background_jobs SET status = ? WHERE id = ?').run(status, job.id);
  }
  return jest.mocked(generateEmbeddingForUser).mock.calls.length;
}
async function chunksIn(store: string, count: number): Promise<string[]> {
  const chunks: string[] = [];
  for (let i = 0; i < count; i++) chunks.push(await chunkIn(store));
  return chunks;
}
const closeFileOf = (chunk: string) => index()
  .prepare('UPDATE doc_mount_file_links SET allowEmbed = 0 WHERE id = (SELECT linkId FROM doc_mount_chunks WHERE id = ?)').run(chunk);

/** Until nothing whose name starts with `label` has been running for a while. */
async function settled(since: number, label: string): Promise<void> {
  for (let quiet = 0; quiet < 5;) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    quiet = operationsOpenSince(since).some((open) => open.startsWith(label)) ? 0 : quiet + 1;
  }
}

/** The part of a start that is about document stores, until all it left running has ended. */
async function start(): Promise<void> {
  const progress = { setCurrent: jest.fn(), setSubProgress: jest.fn(), publish: jest.fn() };
  const began = performance.now();
  await runStartupPhases(
    SERVER_STARTUP_PHASES.filter(({ id }) => PHASES.includes(id)), 'server',
    createStartupContext({ logger, startupState: {} as never, startupProgress: progress as never }),
  );
  await settled(began, 'start-up');
}

beforeAll(async () => {
  instance = await startRealInstance('requeue-unembedded', { template: true });
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
}, 240_000);
afterAll(async () => {
  await instance?.stop();
  await Promise.all(folders.map((folder) => fs.rm(folder, { recursive: true, force: true })));
});
beforeEach(async () => {
  main().exec('DELETE FROM background_jobs; DELETE FROM embedding_status; DELETE FROM embedding_profiles');
  index().exec('DELETE FROM doc_mount_chunks; UPDATE doc_mount_points SET enabled = 0');
  jest.mocked(embeddingProfileLacksKey).mockResolvedValue(false);
  profileId = (await repos().embeddingProfiles.create({
    name: 'Vectors', provider: 'OLLAMA', modelName: 'm', baseUrl: 'http://localhost:11434', dimensions: 4, isDefault: true, tags: [],
  } as never)).id;
  await repos().embeddingProfiles.makeDefault(profileId);
});

describe('at a start', () => {
  it('a chunk whose job gave up on a timeout is queued, in a store nothing writes to', async () => {
    const chunk = await chunkIn(await makeStore());
    await failed(chunk, TIMEOUT);
    await start();
    expect(jobsFor(chunk)).toEqual(['PENDING']);
  });

  it('a chunk that never had a status row is queued', async () => {
    const chunk = await chunkIn(await makeStore());
    await start();
    expect(jobsFor(chunk)).toEqual(['PENDING']);
  });

  it.each([OVERSIZE, 'Empty input — nothing to embed'])('a chunk that failed for good is not: %s', async (error) => {
    const store = await makeStore();
    const [chunk, beside] = [await chunkIn(store), await chunkIn(store)];
    await failed(chunk, error);
    await start();
    expect(jobsFor(chunk)).toEqual([]);
    expect(jobsFor(beside)).toEqual(['PENDING']);
  });

  it('a chunk of a file that may not be embedded is not', async () => {
    const store = await makeStore();
    const chunk = await chunkIn(store);
    const beside = await chunkIn(store);
    index().prepare('UPDATE doc_mount_file_links SET allowEmbed = 0 WHERE id = (SELECT linkId FROM doc_mount_chunks WHERE id = ?)').run(chunk);
    await start();
    expect(jobsFor(chunk)).toEqual([]);
    expect(jobsFor(beside)).toEqual(['PENDING']);
  });

  it('a second start queues no second job', async () => {
    const chunk = await chunkIn(await makeStore());
    await start();
    await start();
    expect(jobsFor(chunk)).toEqual(['PENDING']);
  });

  it.each(['PENDING', 'PROCESSING', 'FAILED', 'PAUSED'] as const)('a chunk whose job is %s gets no second one', async (status) => {
    const store = await makeStore();
    const [chunk, beside] = [await chunkIn(store), await chunkIn(store)];
    await jobIn(status, chunk);
    await start();
    expect(jobsFor(chunk)).toEqual([status]);
    expect(jobsFor(beside)).toEqual(['PENDING']);
  });

  it('a chunk whose job is over is queued once for each start, however often it fails', async () => {
    const chunk = await chunkIn(await makeStore());
    await jobIn('DEAD', chunk);
    await failed(chunk, TIMEOUT);
    await start();
    expect(jobsFor(chunk).sort()).toEqual(['DEAD', 'PENDING']);
  });

  it('with the API key missing the job is held, and a second start adds none', async () => {
    jest.mocked(embeddingProfileLacksKey).mockResolvedValue(true);
    const chunk = await chunkIn(await makeStore());
    await start();
    await start();
    expect(jobsFor(chunk)).toEqual(['HELD']);
  });

  it.each(['no default profile', 'a Built-in profile that is not fitted yet'])('with %s nothing is queued', async (which) => {
    const chunk = await chunkIn(await makeStore());
    if (which === 'no default profile') main().exec('UPDATE embedding_profiles SET isDefault = 0');
    else main().exec("UPDATE embedding_profiles SET provider = 'BUILTIN'");
    expect((await requeueUnembeddedChunks({ act: true })).skippedReason).toBe('no-embedding');
    await start();
    expect(jobsFor(chunk)).toEqual([]);
  });

  it.each([
    ['switched off', { enabled: false }],
    ['being converted', { conversionStatus: 'converting' }],
    ['being deconverted', { conversionStatus: 'deconverting' }],
    ['being built by an import', { enabled: false, conversionStatus: 'converting' }],
  ])('a store that is %s gets nothing, and the one beside it does', async (_state, state) => {
    const [store, open] = [await makeStore(), await makeStore()];
    const [chunk, beside] = [await chunkIn(store), await chunkIn(open)];
    await repos().docMountPoints.update(store, state as never);
    await start();
    expect(jobsFor(chunk)).toEqual([]);
    expect(jobsFor(beside)).toEqual(['PENDING']);
  });

  it('a store whose row is damaged does not stop the others', async () => {
    const [damaged, sound] = [await makeStore(), await makeStore()];
    const chunk = await chunkIn(sound);
    await chunkIn(damaged);
    index().prepare("UPDATE doc_mount_points SET mountType = 'attic' WHERE id = ?").run(damaged);
    try {
      expect((await requeueUnembeddedChunks({ act: true })).unread).toEqual([damaged]);
      expect(jobsFor(chunk)).toEqual(['PENDING']);
    } finally {
      index().prepare("UPDATE doc_mount_points SET mountType = 'database' WHERE id = ?").run(damaged);
    }
  });
});

describe('what the scans of a start chunk', () => {
  it('in a database store is queued without the watcher, whose listener nobody loaded', async () => {
    const store = await makeStore();
    const lost = await chunkIn(store);
    // The file is there and its chunks are gone, as after a write that was cut off.
    index().prepare('DELETE FROM doc_mount_chunks WHERE id = ?').run(lost);

    await start();

    const made = chunksOf(store);
    expect(made).toHaveLength(1);
    expect(made).not.toContain(lost);
    expect(jobsFor(made[0])).toEqual(['PENDING']);
    expect(mockWatcherLoaded).toBe(false);
  });

  it('in a folder is queued once', async () => {
    const basePath = await fs.mkdtemp(path.join(os.tmpdir(), 'requeue-folder-'));
    folders.push(basePath);
    await fs.writeFile(path.join(basePath, 'quay.md'), 'The quay is swept at dawn.');
    const store = await makeStore({ basePath, mountType: 'filesystem' });

    await start();

    const made = chunksOf(store);
    expect(made).toHaveLength(1);
    expect(jobsFor(made[0])).toEqual(['PENDING']);
  });
});

it('the scans that follow a restore end with the same pass', async () => {
  const store = await makeStore();
  const lost = await chunkIn(store);
  index().prepare('DELETE FROM doc_mount_chunks WHERE id = ?').run(lost);
  await repos().docMountFileLinks.settleChunkCounts();

  scanStoresAfterRestore(1);
  for (let i = 0; i < 200 && jobsFor(chunksOf(store)[0] ?? '').length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 10));

  expect(jobsFor(chunksOf(store)[0])).toEqual(['PENDING']);
  expect(mockWatcherLoaded).toBe(false);
});

describe('beside the dimension reconcile', () => {
  it('a chunk whose vector has another width is left to it, and one job is left for each chunk when both have run', async () => {
    const store = await makeStore();
    const [narrow, none] = [await chunkIn(store), await chunkIn(store)];
    await repos().docMountChunks.updateEmbedding(narrow, new Float32Array([0.6, 0.8]));

    await start();

    expect(jobsFor(narrow)).toEqual([]);
    expect(jobsFor(none)).toEqual(['PENDING']);
    const [reindex] = await repos().backgroundJobs.findAbsorbers('EMBEDDING_REINDEX_ALL', ['PENDING']);
    expect(reindex.payload).toMatchObject({ scope: 'mismatched-dim' });

    await handleEmbeddingReindexAll(reindex);
    await start();
    expect(jobsFor(narrow)).toEqual(['PENDING']);
    expect(jobsFor(none)).toEqual(['PENDING']);
  });
});

it('a plan says store by store what would be queued, and writes nothing', async () => {
  const store = await makeStore();
  const [timedOut, oversize, closed, waiting] = [await chunkIn(store), await chunkIn(store), await chunkIn(store), await chunkIn(store)];
  await failed(timedOut, TIMEOUT);
  await failed(oversize, OVERSIZE);
  index().prepare('UPDATE doc_mount_file_links SET allowEmbed = 0 WHERE id = (SELECT linkId FROM doc_mount_chunks WHERE id = ?)').run(closed);
  await jobIn('PENDING', waiting);
  const counts = { mountPointId: store, queued: 1, inQueue: 1, permanent: 1, closed: 1, heldBack: 0, failed: 0 };

  expect(await requeueUnembeddedChunks({ act: false })).toEqual({ skippedReason: null, stores: [counts], queued: 1, heldBack: 0, unread: [] });
  expect(jobsFor(timedOut)).toEqual([]);

  expect((await requeueUnembeddedChunks({ act: true })).stores).toEqual([counts]);
  expect(jobsFor(timedOut)).toEqual(['PENDING']);
  expect((await requeueUnembeddedChunks({ act: true })).queued).toBe(0);
});

it('a list of stores or a profile that cannot be read is an error and not "nothing to do"', async () => {
  for (const table of ['embedding_profiles', 'doc_mount_points']) {
    const mend = instance.breakTable(table);
    try {
      await expect(requeueUnembeddedChunks({ act: true })).rejects.toThrow();
    } finally {
      mend();
    }
  }
});

it('a write to the store asks by the same rule: a chunk that failed for good gets no job', async () => {
  const store = await makeStore();
  const [oversize, fresh] = [await chunkIn(store), await chunkIn(store)];
  await failed(oversize, OVERSIZE);
  expect(await enqueueEmbeddingJobsForMountPoint(store)).toBe(1);
  expect([jobsFor(oversize), jobsFor(fresh)]).toEqual([[], ['PENDING']]);
});

it('the daily maintenance runs the same pass, in the server', async () => {
  const chunk = await chunkIn(await makeStore());
  await failed(chunk, TIMEOUT);
  const summary = await runScheduledMaintenance();
  expect(summary.unembeddedChunks).toEqual({ queued: 1, heldBack: 0, unreadStores: 0 });
  expect(jobsFor(chunk)).toEqual(['PENDING']);
});

describe('while the provider refuses every text', () => {
  it.each([
    // Nine each time: fewer chunks than a pass tries again.
    [3, [9, 9, 9, 9, 9]],
    // The first pass asks for all of them, each later one for 25 of three attempts.
    [60, [180, 75, 75, 75, 75]],
  ])('five passes over %i chunks make a bounded number of calls', async (count, expected) => {
    await chunksIn(await makeStore(), count);
    const calls: number[] = [];
    for (let i = 0; i < 5; i++) {
      await pass();
      calls.push(await runJobs(() => true));
      await later();
    }
    expect(calls).toEqual(expected);
  });

  it('a pass tries 25 again over all stores together and holds back the rest, and says so', async () => {
    for (const store of [await makeStore(), await makeStore()]) {
      for (const chunk of await chunksIn(store, 20)) await failed(chunk, TIMEOUT);
    }
    expect(await requeueUnembeddedChunks({ act: false })).toMatchObject({ queued: 25, heldBack: 15 });
    expect(await pass()).toMatchObject({ queued: 25, heldBack: 15 });
    expect(queuedChunks()).toHaveLength(25);
    // The ones that still wait are this pass's 25.
    expect(await pass()).toMatchObject({ queued: 0, heldBack: 15 });
    expect(queuedChunks()).toHaveLength(25);
  });

  it('two passes at once try 25 again between them', async () => {
    for (const chunk of await chunksIn(await makeStore(), 60)) await failed(chunk, TIMEOUT);
    await Promise.all([pass(), pass()]);
    expect(queuedChunks()).toHaveLength(25);
  });

  it('chunks with no failure are all queued beside them', async () => {
    const store = await makeStore();
    for (const chunk of await chunksIn(store, 30)) await failed(chunk, TIMEOUT);
    const fresh = await chunksIn(store, 40);
    expect(await pass()).toMatchObject({ queued: 65, heldBack: 5 });
    expect(queuedChunks()).toEqual(expect.arrayContaining(fresh));
  });

  it('a success of the profile after the failures lets all of them go, and one before them does not', async () => {
    const old = randomUUID();
    await repos().embeddingStatus.markAsEmbedded('MEMORY', old, profileId);
    await later();
    for (const chunk of await chunksIn(await makeStore(), 40)) await failed(chunk, TIMEOUT);
    expect(await pass()).toMatchObject({ queued: 25, heldBack: 15 });
    await later();
    await repos().embeddingStatus.markAsEmbedded('MEMORY', randomUUID(), randomUUID());
    expect(await pass()).toMatchObject({ queued: 0, heldBack: 15 });
    await repos().embeddingStatus.markAsEmbedded('MEMORY', randomUUID(), profileId);
    expect(await pass()).toMatchObject({ queued: 15, heldBack: 0 });
    expect(queuedChunks()).toHaveLength(40);
  });

  it('texts that are refused every time do not keep the others from their turn', async () => {
    const store = await makeStore();
    const refused = await chunksIn(store, 30);
    const good = await chunkIn(store);
    for (const chunk of [...refused, good]) { await failed(chunk, TIMEOUT); await later(); }
    const goodText = index().prepare('SELECT content FROM doc_mount_chunks WHERE id = ?').pluck().get(good) as string;
    // The oldest failures first, and a chunk that fails again goes to the end.
    await pass();
    expect(queuedChunks().sort()).toEqual(refused.slice(0, 25).sort());
    await runJobs((text) => text !== goodText);
    await pass();
    expect(queuedChunks()).toContain(good);
    await runJobs((text) => text !== goodText);
    expect(await repos().docMountChunks.countUnembeddedByMountPointId(store)).toBe(30);
  });

  it('a write to the store, or Scan, asks for all of its chunks', async () => {
    const store = await makeStore();
    for (const chunk of await chunksIn(store, 40)) await failed(chunk, TIMEOUT);
    await pass();
    expect(await enqueueEmbeddingJobsForMountPoint(store)).toBe(15);
    expect(queuedChunks()).toHaveLength(40);
  });
});

it('the limit holds at each start, also while a help page has no vector and the reconcile asks for a reindex', async () => {
  for (const chunk of await chunksIn(await makeStore(), 60)) await failed(chunk, TIMEOUT);
  await syncHelpDocs();
  const calls: number[] = [];
  try {
    for (let i = 0; i < 4; i++) {
      await start();
      const [reindex] = await repos().backgroundJobs.findAbsorbers('EMBEDDING_REINDEX_ALL', ['PENDING']);
      await handleEmbeddingReindexAll(reindex);
      main().prepare("UPDATE background_jobs SET status = 'COMPLETED' WHERE id = ?").run(reindex.id);
      calls.push(await runJobs(() => true));
      await later();
    }
  } finally {
    main().exec('DELETE FROM help_docs');
  }
  expect(calls).toEqual([75, 75, 75, 75]);
}, 60_000);

it('a partial reindex leaves the waiting and the paused job of a chunk without a vector as they are', async () => {
  const store = await makeStore();
  const [waits, paused, narrow] = await chunksIn(store, 3);
  await jobIn('PENDING', waits);
  await jobIn('PAUSED', paused);
  await repos().docMountChunks.updateEmbedding(narrow, new Float32Array([0.6, 0.8]));
  await start();
  const [reindex] = await repos().backgroundJobs.findAbsorbers('EMBEDDING_REINDEX_ALL', ['PENDING']);
  await handleEmbeddingReindexAll(reindex);
  const jobs = main().prepare("SELECT status, priority FROM background_jobs WHERE type = 'EMBEDDING_GENERATE' AND json_extract(payload, '$.entityId') = ?");
  expect(jobs.all(waits)).toEqual([{ status: 'PENDING', priority: 300 }]);
  expect(jobs.all(paused)).toEqual([{ status: 'PAUSED', priority: 300 }]);
  expect(jobsFor(narrow)).toEqual(['PENDING']);
});

it('a retry that cannot be queued is counted, and the counts are all of the chunks', async () => {
  const store = await makeStore();
  for (const chunk of await chunksIn(store, 30)) await failed(chunk, TIMEOUT);
  const spy = jest.spyOn(repos().backgroundJobs, 'createBatch').mockRejectedValueOnce(new Error('the disk is full'));
  try {
    expect((await pass()).stores).toEqual([{ mountPointId: store, queued: 0, inQueue: 0, permanent: 0, closed: 0, heldBack: 5, failed: 25 }]);
  } finally {
    spy.mockRestore();
  }
});

it('a lock ends the pass: nothing is queued once it has let go, and the stores left are not called unreadable', async () => {
  for (let i = 0; i < 12; i++) await chunksIn(await makeStore(), 3);
  const count = repos().docMountChunks.countUnembeddedByMountPointId.bind(repos().docMountChunks);
  const slowly = jest.spyOn(repos().docMountChunks, 'countUnembeddedByMountPointId').mockImplementation(async (id) => {
    await later();
    return count(id);
  });
  const running = pass();
  while (queuedChunks().length === 0) await new Promise((resolve) => setImmediate(resolve));
  await suspendDeferredWork();
  const atTheLock = queuedChunks().length;
  const result = await running;
  try {
    expect(atTheLock).toBeLessThan(36);
    expect(queuedChunks()).toHaveLength(atTheLock);
    expect(result).toMatchObject({ queued: atTheLock, unread: [] });
  } finally {
    slowly.mockRestore();
    resumeDeferredWork();
  }
  await pass();
  expect(queuedChunks()).toHaveLength(36);
});

describe('what cannot be read sends no text to the provider', () => {
  it.each([
    ['doc_mount_file_links', 'a file that may not be embedded', (chunk: string) => { closeFileOf(chunk); }],
    ['embedding_status', 'a text that is too long', (chunk: string) => failed(chunk, OVERSIZE)],
  ])('%s: %s is not queued, by a pass or a write, and the store is named', async (table, _what, spoil) => {
    const store = await makeStore();
    const chunk = await chunkIn(store);
    await spoil(chunk);
    const mend = instance.breakTable(table);
    let result: Awaited<ReturnType<typeof pass>>;
    try {
      result = await pass();
      await enqueueEmbeddingJobsForMountPoint(store).then(() => { throw new Error('the write heard of nothing'); }, (error) => {
        expect(String(error)).not.toContain('heard of nothing');
      });
    } finally {
      mend();
    }
    expect(queuedChunks()).toEqual([]);
    expect(result).toMatchObject({ queued: 0, unread: [store] });
  });
});

it.each([['PENDING', false], ['HELD', true]] as const)('#1010: a write raises the lane of a %s job that a pass queued, and adds none', async (status, lacksKey) => {
  jest.mocked(embeddingProfileLacksKey).mockResolvedValue(lacksKey);
  const store = await makeStore();
  const chunk = await chunkIn(store);
  const lanes = () => main().prepare("SELECT status, priority FROM background_jobs WHERE type = 'EMBEDDING_GENERATE' AND json_extract(payload, '$.entityId') = ?").all(chunk);
  await pass();
  expect(lanes()).toEqual([{ status, priority: LANE_PRIORITY.backfill }]);
  expect(await enqueueEmbeddingJobsForMountPoint(store)).toBe(0);
  expect(lanes()).toEqual([{ status, priority: LANE_PRIORITY.indexing }]);
  // And nothing lowers it again.
  await pass();
  expect(lanes()).toEqual([{ status, priority: LANE_PRIORITY.indexing }]);
});
