/**
 * Which chunks of a store are embedded: those of a file that allows it, whose
 * text on disk is the indexed one, in a store that is open for work. A real
 * instance; the provider is a stub.
 */

jest.unmock('@/lib/file-storage/character-vault-bridge');
// Nothing here may claim a job: each test runs the handler itself.
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
// No provider plugin is loaded, and a profile whose plugin is missing counts as one without its key.
jest.mock('@/lib/embedding/profile-key', () => ({
  ...jest.requireActual('@/lib/embedding/profile-key'), embeddingProfileLacksKey: jest.fn(async () => false),
}));
// The provider: never called for real.
jest.mock('@/lib/embedding/embedding-service', () => ({
  ...jest.requireActual('@/lib/embedding/embedding-service'), generateEmbeddingForUser: jest.fn(),
}));

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { handleEmbeddingGenerate } from '@/lib/background-jobs/handlers/embedding-generate';
import { handleEmbeddingReindexAll } from '@/lib/background-jobs/handlers/embedding-reindex';
import { enqueueEmbeddingReindexAll } from '@/lib/background-jobs/queue-service';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { generateEmbeddingForUser } from '@/lib/embedding/embedding-service';
import { logger } from '@/lib/logger';
import { getGeneralMountPointId, setBuiltInStorePointer } from '@/lib/instance-settings';
import { chunksToEmbed, dropVectorsOfClosedChunks } from '@/lib/mount-index/chunks-to-embed';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { searchDocumentChunks } from '@/lib/mount-index/document-search';
import { enqueueEmbeddingJobsForMountPoint } from '@/lib/mount-index/embedding-scheduler';
import { enqueueEmbeddingJobsScoped } from '@/lib/mount-index/reindex';
import { scanMountPoint } from '@/lib/mount-index/scanner';
import { convertStoreToDatabase, deconvertStoreToFilesystem, updateStore } from '@/lib/mount-index/store-admin';
import { resumeDeferredWork, suspendDeferredWork } from '@/lib/process/deferred-work';
import { stopMountWatchers } from '@/lib/mount-index/watcher';
import { getRepositories } from '@/lib/repositories/factory';
import { reconcileEmbeddingDimensions } from '@/lib/startup/reconcile-embedding-dimensions';
import { requeueUnembeddedChunks } from '@/lib/startup/requeue-unembedded-chunks';

let instance: RealInstance;
let profileId: string;
let store: string;
const repos = () => getRepositories();
const index = () => getRawMountIndexDatabase()!;
const main = () => getRawDatabase()!;

const folders: string[] = [];
const makeStore = async (patch: object = {}): Promise<string> => (await repos().docMountPoints.create({
  name: `Shelf ${randomUUID()}`, basePath: '', mountType: 'database', storeType: 'documents',
  includePatterns: [], excludePatterns: [], enabled: true,
  lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
  fileCount: 0, chunkCount: 0, totalSizeBytes: 0, ...patch,
} as never)).id;
const scan = async (id: string) => scanMountPoint((await repos().docMountPoints.findById(id))!);
const chunksOf = (id: string) =>
  index().prepare('SELECT id FROM doc_mount_chunks WHERE mountPointId = ? ORDER BY id').pluck().all(id) as string[];
/** A document of one chunk, which has no vector. Answers the chunk. */
async function chunkIn(id: string, name = `${randomUUID()}.md`): Promise<string> {
  const before = new Set(chunksOf(id));
  await writeDatabaseDocument(id, name, `The quay is swept at dawn. ${randomUUID()}`);
  return chunksOf(id).find((chunk) => !before.has(chunk))!;
}
const setEmbed = (chunk: string, allow: 0 | 1) => index()
  .prepare('UPDATE doc_mount_file_links SET allowEmbed = ? WHERE id = (SELECT linkId FROM doc_mount_chunks WHERE id = ?)').run(allow, chunk);
const vectorOf = (chunk: string) => index().prepare('SELECT embedding FROM doc_mount_chunks WHERE id = ?').pluck().get(chunk);
const textOf = (chunk: string) => index().prepare('SELECT content FROM doc_mount_chunks WHERE id = ?').pluck().get(chunk) as string;
const statusOf = (chunk: string) => main().prepare('SELECT status FROM embedding_status WHERE entityId = ?').pluck().all(chunk) as string[];
const queued = () => main()
  .prepare("SELECT json_extract(payload, '$.entityId') FROM background_jobs WHERE type = 'EMBEDDING_GENERATE' AND status = 'PENDING' AND json_extract(payload, '$.entityType') = 'MOUNT_CHUNK'")
  .pluck().all() as string[];
const sent = () => jest.mocked(generateEmbeddingForUser).mock.calls.map(([text]) => text);

/** A running job for the chunk. */
const jobFor = (chunk: string, attempts = 1) => repos().backgroundJobs.create({
  type: 'EMBEDDING_GENERATE', status: 'PROCESSING', payload: { entityType: 'MOUNT_CHUNK', entityId: chunk, profileId },
  priority: 300, attempts, maxAttempts: 3, lastError: null, scheduledAt: new Date().toISOString(), startedAt: null, completedAt: null,
} as never);
async function reindex(scope: 'all' | 'mismatched-dim'): Promise<void> {
  await enqueueEmbeddingReindexAll({ profileId, scope });
  const [job] = await repos().backgroundJobs.findAbsorbers('EMBEDDING_REINDEX_ALL', ['PENDING']);
  await handleEmbeddingReindexAll(job);
  main().exec("DELETE FROM background_jobs WHERE type = 'EMBEDDING_REINDEX_ALL'");
}

beforeAll(async () => {
  instance = await startRealInstance('files-not-embedded', { template: true });
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
}, 240_000);
afterAll(async () => {
  // The conversions leave their folder watched.
  stopMountWatchers();
  await instance?.stop();
  await Promise.all(folders.map((folder) => fs.rm(folder, { recursive: true, force: true })));
});
beforeEach(async () => {
  main().exec('DELETE FROM background_jobs; DELETE FROM embedding_status; DELETE FROM embedding_profiles');
  index().exec('DELETE FROM doc_mount_chunks; UPDATE doc_mount_points SET enabled = 0');
  jest.mocked(generateEmbeddingForUser).mockReset().mockResolvedValue(
    { embedding: new Float32Array([1, 0, 0, 0]), model: 'm', dimensions: 4, provider: 'OLLAMA' } as never);
  profileId = (await repos().embeddingProfiles.create({
    name: 'Vectors', provider: 'OLLAMA', modelName: 'm', baseUrl: 'http://localhost:11434', dimensions: 4, isDefault: true, tags: [],
  } as never)).id;
  await repos().embeddingProfiles.makeDefault(profileId);
  store = await makeStore();
});

describe('the embedding job', () => {
  it('a chunk of a file that does not allow embedding gets no provider call, and one that does gets its vector', async () => {
    const [closed, open] = [await chunkIn(store), await chunkIn(store)];
    const [closedJob, openJob] = [await jobFor(closed), await jobFor(open)];
    setEmbed(closed, 0);
    await repos().embeddingStatus.markAsFailed('MOUNT_CHUNK', closed, profileId, 'The request timed out');

    await handleEmbeddingGenerate(closedJob);
    await handleEmbeddingGenerate(openJob);

    expect(sent()).toEqual([textOf(open)]);
    expect(vectorOf(closed)).toBeNull();
    expect(vectorOf(open)).not.toBeNull();
    // No status row: neither a failure to try again nor something that still waits.
    expect(statusOf(closed)).toEqual([]);
  });

  it('is not asked for again by the daily pass, until the file allows it', async () => {
    const chunk = await chunkIn(store);
    setEmbed(chunk, 0);
    await handleEmbeddingGenerate(await jobFor(chunk));
    main().exec('DELETE FROM background_jobs');

    expect((await requeueUnembeddedChunks({ act: true })).stores).toEqual([expect.objectContaining({ queued: 0, closed: 1, heldBack: 0 })]);
    setEmbed(chunk, 1);
    expect((await requeueUnembeddedChunks({ act: true })).queued).toBe(1);
  });

  it.each([[1, []], [3, ['FAILED']]])('sends nothing when the file cannot be read, and fails, on attempt %i of 3', async (attempts, status) => {
    const chunk = await chunkIn(store);
    setEmbed(chunk, 0);
    const job = await jobFor(chunk, attempts);
    const mend = instance.breakTable('doc_mount_file_links');
    try {
      await expect(handleEmbeddingGenerate(job)).rejects.toMatchObject({ code: 'READ_FAILED' });
    } finally {
      mend();
    }
    expect(sent()).toEqual([]);
    expect(statusOf(chunk)).toEqual(status);
  });

  it('sends nothing for a chunk whose file is gone, and no pass asks for it', async () => {
    const chunk = await chunkIn(store);
    index().pragma('foreign_keys = OFF');
    index().prepare('UPDATE doc_mount_chunks SET linkId = ? WHERE id = ?').run(randomUUID(), chunk);
    index().pragma('foreign_keys = ON');
    await handleEmbeddingGenerate(await jobFor(chunk));
    main().exec('DELETE FROM background_jobs');

    expect(sent()).toEqual([]);
    expect((await requeueUnembeddedChunks({ act: true })).queued).toBe(0);
  });

  it('sends nothing for the file of a theme draft', async () => {
    const general = await getGeneralMountPointId();
    // Made while the store is an ordinary one: in Quilltap General the chunker makes none.
    const draft = await chunkIn(store, 'Themes/harbour/notes.md');
    await setBuiltInStorePointer('generalMountPointId' as never, store);
    try {
      expect(await getGeneralMountPointId()).toBe(store);
      await handleEmbeddingGenerate(await jobFor(draft));
    } finally {
      if (general) await setBuiltInStorePointer('generalMountPointId' as never, general);
    }
    expect(sent()).toEqual([]);
  });
});

describe('a request for vectors', () => {
  it.each([false, true])('Embed queues no job for a chunk of a file that does not allow embedding (force: %s)', async (force) => {
    const [closed, open] = [await chunkIn(store), await chunkIn(store)];
    setEmbed(closed, 0);
    const mountPoint = (await repos().docMountPoints.findById(store))!;

    expect(await enqueueEmbeddingJobsScoped(mountPoint, { force })).toMatchObject({ queued: 1, skipped: 1 });
    expect(queued()).toEqual([open]);
  });

  it('a full reindex queues no job for one, and leaves it no old vector and no status row', async () => {
    const [closed, open] = [await chunkIn(store), await chunkIn(store)];
    await repos().docMountChunks.updateEmbedding(closed, new Float32Array([1, 0, 0, 0]));
    await repos().embeddingStatus.markAsEmbedded('MOUNT_CHUNK', closed, profileId);
    setEmbed(closed, 0);

    await reindex('all');

    expect(queued()).toEqual([open]);
    expect(vectorOf(closed)).toBeNull();
    expect(statusOf(closed)).toEqual([]);
  });

  it('a partial reindex queues no job for one, and the next start does not ask for another', async () => {
    const [closed, open] = [await chunkIn(store), await chunkIn(store)];
    for (const chunk of [closed, open]) await repos().docMountChunks.updateEmbedding(chunk, new Float32Array([0.6, 0.8]));
    setEmbed(closed, 0);

    await reindex('mismatched-dim');
    expect(queued()).toEqual([open]);

    await repos().docMountChunks.updateEmbedding(open, new Float32Array([1, 0, 0, 0]));
    expect((await reconcileEmbeddingDimensions()).mismatched.mountChunks).toBe(0);
  });

  it.each(['all', 'mismatched-dim'] as const)('a reindex (%s) queues nothing for a store whose files cannot be read', async (scope) => {
    const chunk = await chunkIn(store);
    await repos().docMountChunks.updateEmbedding(chunk, new Float32Array([0.6, 0.8]));
    setEmbed(chunk, 0);
    const mend = instance.breakTable('doc_mount_file_links');
    try {
      await reindex(scope);
    } finally {
      mend();
    }
    expect(queued()).toEqual([]);
  });
});

describe('a file in a folder', () => {
  const OPEN = '# Quay\n\nThe quay is swept at dawn.\n';
  let folder: string;
  let file: string;
  let chunk: string;
  beforeEach(async () => {
    folder = await fs.mkdtemp(path.join(os.tmpdir(), 'files-embedded-'));
    folders.push(folder);
    file = path.join(folder, 'quay.md');
    await fs.writeFile(file, OPEN);
    store = await makeStore({ basePath: folder, mountType: 'filesystem' });
    await scan(store);
    [chunk] = chunksOf(store);
  });
  /** Save the file with a time of its own, as a later save has. */
  const save = async (text: string) => {
    await fs.writeFile(file, text);
    const later = new Date(Date.now() + 5_000);
    await fs.utimes(file, later, later);
  };

  it('that is as it was indexed is sent', async () => {
    await handleEmbeddingGenerate(await jobFor(chunk));
    expect(sent()).toEqual([textOf(chunk)]);
    expect(vectorOf(chunk)).not.toBeNull();
  });

  it('that was saved again with the same text is sent', async () => {
    await save(OPEN);
    await handleEmbeddingGenerate(await jobFor(chunk));
    expect(sent()).toHaveLength(1);
  });

  it('that says embed: false on disk is not sent, before its scan or after it', async () => {
    const job = await jobFor(chunk);
    await save(`---\nembed: false\n---\n${OPEN}`);
    await handleEmbeddingGenerate(job);
    expect(statusOf(chunk)).toEqual([]);

    await scan(store);
    main().exec('DELETE FROM background_jobs');
    await enqueueEmbeddingJobsForMountPoint(store);
    expect([sent(), queued()]).toEqual([[], []]);
  });

  it('that was edited is sent as it is after its scan', async () => {
    const job = await jobFor(chunk);
    await save(`${OPEN}\nAnd again at noon.\n`);
    await handleEmbeddingGenerate(job);
    expect(sent()).toEqual([]);

    await scan(store);
    main().exec('DELETE FROM background_jobs');
    await enqueueEmbeddingJobsForMountPoint(store);
    const [edited] = chunksOf(store);
    expect(edited).not.toBe(chunk);
    expect(queued()).toEqual([edited]);
    await handleEmbeddingGenerate(await jobFor(edited));
    expect(sent()).toEqual([expect.stringContaining('noon')]);
  });

  it('that is not there is not sent, and the job completes', async () => {
    const job = await jobFor(chunk);
    await fs.rm(file);
    await handleEmbeddingGenerate(job);
    expect(sent()).toEqual([]);
    expect(statusOf(chunk)).toEqual([]);
  });

  it('that cannot be read is not sent, and the job fails', async () => {
    const job = await jobFor(chunk);
    await save(OPEN);
    await fs.chmod(file, 0o000);
    try {
      await expect(handleEmbeddingGenerate(job)).rejects.toMatchObject({ code: 'EACCES' });
    } finally {
      await fs.chmod(file, 0o600);
    }
    expect(sent()).toEqual([]);
  });
});

it.each([
  ['the file', (chunk: string) => { setEmbed(chunk, 0); }],
  ['the store', async () => { await repos().docMountPoints.update(store, { enabled: false }); }],
])('no vector is stored when %s is closed by the time it arrives', async (_what, close) => {
  const chunk = await chunkIn(store);
  jest.mocked(generateEmbeddingForUser).mockImplementationOnce(async () => {
    await close(chunk);
    return { embedding: new Float32Array([1, 0, 0, 0]), model: 'm', dimensions: 4, provider: 'OLLAMA' } as never;
  });
  await handleEmbeddingGenerate(await jobFor(chunk));
  expect(sent()).toHaveLength(1);
  expect(vectorOf(chunk)).toBeNull();
  expect(statusOf(chunk)).toEqual([]);
});

describe('a chunk whose job is declined', () => {
  /** A folder store with one file, whose chunk is embedded, and a job to embed it again. */
  async function embeddedInFolder(name = 'quay.md') {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'declined-'));
    folders.push(folder, `${folder}-away`);
    const file = path.join(folder, name);
    await fs.writeFile(file, 'The quay is swept at dawn.');
    store = await makeStore({ basePath: folder, mountType: 'filesystem' });
    await scan(store);
    const [chunk] = chunksOf(store);
    await repos().docMountChunks.updateEmbedding(chunk, new Float32Array([1, 0, 0, 0]));
    return { folder, file, chunk };
  }
  const later = () => new Date(Date.now() + 5_000);
  type Declined = Awaited<ReturnType<typeof embeddedInFolder>>;
  const linkOf = (chunk: string) => index().prepare('SELECT linkId FROM doc_mount_chunks WHERE id = ?').pluck().get(chunk) as string;
  const cases: Array<[string, boolean, (it: Declined) => unknown]> = [
    ['the index says that the file is closed', false, ({ chunk }) => setEmbed(chunk, 0)],
    ['the store is switched off', true, () => repos().docMountPoints.update(store, { enabled: false })],
    ['the store is being converted', true, () => repos().docMountPoints.update(store, { conversionStatus: 'converting' })],
    ['the folder of the store is away', true, ({ folder }) => fs.rename(folder, `${folder}-away`)],
    ['the file is gone from its folder', true, ({ file }) => fs.rm(file)],
    ['the file has changed', true, async ({ file }) => { await fs.writeFile(file, 'It is swept at noon.'); await fs.utimes(file, later(), later()); }],
    ['the bytes of the file are in the cloud', true, async ({ file }) => {
      await fs.rm(file);
      await fs.writeFile(file, '');
      await fs.truncate(file, 1 << 20);
      await fs.utimes(file, later(), later());
    }],
    ['its link is damaged', true, ({ chunk }) => index().prepare("UPDATE doc_mount_file_links SET allowEmbed = 'maybe' WHERE id = ?").run(linkOf(chunk))],
  ];

  it.each(cases)('%s: nothing is sent, and the vector is kept: %s', async (_when, isKept, decline) => {
    const declined = await embeddedInFolder();
    const { chunk } = declined;
    const job = await jobFor(chunk);
    await repos().embeddingStatus.markAsEmbedded('MOUNT_CHUNK', chunk, profileId);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await decline(declined);

    await handleEmbeddingGenerate(job);

    expect(sent()).toEqual([]);
    expect([vectorOf(chunk) !== null, statusOf(chunk)]).toEqual(isKept ? [true, ['EMBEDDED']] : [false, []]);

    // A row that waits, or a failure, stands for nothing once the job is over.
    await repos().embeddingStatus.markAsFailed('MOUNT_CHUNK', chunk, profileId, 'The request timed out');
    await handleEmbeddingGenerate(job);
    expect(statusOf(chunk)).toEqual([]);
  });

  it('is not asked for while the folder of its store is away, and is once it is back', async () => {
    const { folder, chunk } = await embeddedInFolder();
    index().prepare('UPDATE doc_mount_chunks SET embedding = NULL WHERE id = ?').run(chunk);
    await fs.rename(folder, `${folder}-away`);
    const mountPoint = (await repos().docMountPoints.findById(store))!;
    expect((await requeueUnembeddedChunks({ act: true })).queued).toBe(0);
    expect(await enqueueEmbeddingJobsForMountPoint(store)).toBe(0);
    expect(await enqueueEmbeddingJobsScoped(mountPoint, { force: true })).toMatchObject({ queued: 0, skipped: 1 });

    await fs.rename(`${folder}-away`, folder);
    expect((await requeueUnembeddedChunks({ act: true })).queued).toBe(1);
  });

  it('a file whose time alone has changed is read once for all of its jobs', async () => {
    const { file, chunk } = await embeddedInFolder();
    await fs.utimes(file, later(), later());
    const read = jest.spyOn(fs, 'readFile');
    try {
      for (let i = 0; i < 3; i++) await handleEmbeddingGenerate(await jobFor(chunk));
      expect(read.mock.calls.filter(([name]) => String(name).endsWith('quay.md'))).toHaveLength(1);
    } finally {
      read.mockRestore();
    }
    expect(sent()).toHaveLength(3);
  });
});

describe('vectors of another width', () => {
  it('a search leaves them out and answers with the rest', async () => {
    const [old, sound] = [await chunkIn(store), await chunkIn(store)];
    await repos().docMountChunks.updateEmbedding(old, new Float32Array([0.6, 0.8]));
    await repos().docMountChunks.updateEmbedding(sound, new Float32Array([1, 0, 0, 0]));
    const found = await searchDocumentChunks(new Float32Array([1, 0, 0, 0]), { mountPointIds: [store] });
    expect(found.map(({ chunkId }) => chunkId)).toEqual([sound]);
  });

  it('a search that finds no other says so', async () => {
    await repos().docMountChunks.updateEmbedding(await chunkIn(store), new Float32Array([0.6, 0.8]));
    await expect(searchDocumentChunks(new Float32Array([1, 0, 0, 0]), { mountPointIds: [store] }))
      .rejects.toMatchObject({ name: 'EmbeddingDimensionMismatchError' });
  });

  // The reconcile and its reindex ask for them. A provider that answers with
  // another width than its profile states would have each pass ask for the store again.
  it('are not asked for by the pass after a write', async () => {
    const [old, sound] = [await chunkIn(store), await chunkIn(store)];
    await repos().docMountChunks.updateEmbedding(old, new Float32Array([0.6, 0.8]));
    await repos().docMountChunks.updateEmbedding(sound, new Float32Array([1, 0, 0, 0]));
    expect(await enqueueEmbeddingJobsForMountPoint(store)).toBe(0);
    expect(queued()).toEqual([]);
  });

  it('the reconcile counts the ones that the reindex queues', async () => {
    const chunks = [await chunkIn(store), await chunkIn(store), await chunkIn(store), await chunkIn(store), await chunkIn(store)];
    const [sound, closed, noContent, damaged, noLink] = chunks;
    for (const chunk of chunks) await repos().docMountChunks.updateEmbedding(chunk, new Float32Array([0.6, 0.8]));
    const setLink = (chunk: string, column: string, value: unknown) => index()
      .prepare(`UPDATE doc_mount_file_links SET ${column} = ? WHERE id = (SELECT linkId FROM doc_mount_chunks WHERE id = ?)`).run(value, chunk);
    index().pragma('foreign_keys = OFF');
    setEmbed(closed, 0);
    setLink(noContent, 'fileId', randomUUID());
    setLink(damaged, 'allowEmbed', 'maybe');
    index().prepare('UPDATE doc_mount_chunks SET linkId = ? WHERE id = ?').run(randomUUID(), noLink);
    index().pragma('foreign_keys = ON');

    const { mismatched } = await reconcileEmbeddingDimensions();
    main().exec('DELETE FROM background_jobs');
    await reindex('mismatched-dim');
    expect(queued()).toEqual([sound]);
    expect(mismatched.mountChunks).toBe(queued().length);

    await repos().docMountChunks.updateEmbedding(sound, new Float32Array([1, 0, 0, 0]));
    expect((await reconcileEmbeddingDimensions()).mismatched.mountChunks).toBe(0);
  });
});

describe('the end of a conversion', () => {
  it('a Deconvert queues what the store lacks', async () => {
    const chunk = await chunkIn(store);
    const target = await fs.mkdtemp(path.join(os.tmpdir(), 'deconverted-'));
    folders.push(target);
    await deconvertStoreToFilesystem(store, target);
    expect(queued()).toEqual([chunk]);
  });

  it('a Convert that cannot read a file says which, and queues what the store lacks', async () => {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'not-converted-'));
    folders.push(folder);
    await fs.writeFile(path.join(folder, 'quay.md'), 'The quay is swept at dawn.');
    await fs.writeFile(path.join(folder, 'pier.md'), 'The pier is not.');
    store = await makeStore({ basePath: folder, mountType: 'filesystem' });
    await scan(store);
    main().exec('DELETE FROM background_jobs');
    await fs.chmod(path.join(folder, 'pier.md'), 0o000);
    try {
      await expect(convertStoreToDatabase(store)).rejects.toMatchObject({ code: 'INCOMPLETE', message: expect.stringContaining('pier.md') });
    } finally {
      await fs.chmod(path.join(folder, 'pier.md'), 0o600);
    }
    expect((await repos().docMountPoints.findById(store))!.conversionStatus).toBe('error');
    expect(queued().sort()).toEqual(chunksOf(store).sort());
    expect(queued()).toHaveLength(2);
  });
});

it('a vector stored since the chunks were read is kept, with its status', async () => {
  const [again, old] = [await chunkIn(store), await chunkIn(store)];
  for (const chunk of [again, old]) {
    await repos().docMountChunks.updateEmbedding(chunk, new Float32Array([1, 0, 0, 0]));
    await repos().embeddingStatus.markAsEmbedded('MOUNT_CHUNK', chunk, profileId);
    setEmbed(chunk, 0);
  }
  await new Promise((resolve) => setTimeout(resolve, 5));
  const readAt = new Date().toISOString();
  const { rows } = await repos().docMountChunks.readEveryOfMountPoint(store);
  const { closed } = await chunksToEmbed(store, rows);
  expect(closed).toHaveLength(2);

  await new Promise((resolve) => setTimeout(resolve, 5));
  setEmbed(again, 1);
  await repos().docMountChunks.updateEmbedding(again, new Float32Array([0, 1, 0, 0]));
  await repos().embeddingStatus.markAsEmbedded('MOUNT_CHUNK', again, profileId);
  await dropVectorsOfClosedChunks(closed, readAt);

  expect([vectorOf(again) !== null, statusOf(again)]).toEqual([true, ['EMBEDDED']]);
  expect([vectorOf(old), statusOf(old)]).toEqual([null, []]);
});

describe('a store that is not open for work', () => {
  it.each([{ enabled: false }, { conversionStatus: 'converting' }, { conversionStatus: 'deconverting' }] as const)('%j: nothing is sent or queued until it is', async (state) => {
    const [chunk, embedded] = [await chunkIn(store), await chunkIn(store)];
    await repos().docMountChunks.updateEmbedding(embedded, new Float32Array([0, 1, 0, 0]));
    const jobs = [await jobFor(chunk), await jobFor(embedded)];
    await repos().docMountPoints.update(store, state as never);
    for (const job of jobs) await handleEmbeddingGenerate(job);
    main().exec('DELETE FROM background_jobs');
    expect(await enqueueEmbeddingJobsForMountPoint(store)).toBe(0);
    expect(await enqueueEmbeddingJobsScoped((await repos().docMountPoints.findById(store))!, { force: true })).toMatchObject({ queued: 0, skipped: 2 });
    expect([sent(), queued(), statusOf(chunk)]).toEqual([[], [], []]);

    await repos().docMountPoints.update(store, { enabled: true, conversionStatus: 'idle' });
    expect(vectorOf(embedded)).not.toBeNull();
    expect(await enqueueEmbeddingJobsForMountPoint(store)).toBe(1);
    await handleEmbeddingGenerate(await jobFor(chunk));
    expect(sent()).toEqual([textOf(chunk)]);
  });

  it('has what it lacks queued when it is switched on', async () => {
    const chunk = await chunkIn(store);
    // What the write itself left to do, first.
    await suspendDeferredWork();
    resumeDeferredWork();
    await updateStore(store, { enabled: false });
    main().exec('DELETE FROM background_jobs');
    await updateStore(store, { enabled: true });
    for (let i = 0; i < 50 && queued().length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(queued()).toEqual([chunk]);
  });
});

describe('a file whose record cannot be used', () => {
  it.each([
    ['its content row is missing', (link: string) => index().prepare('UPDATE doc_mount_file_links SET fileId = ? WHERE id = ?').run(randomUUID(), link)],
    ['its link is damaged', (link: string) => index().prepare("UPDATE doc_mount_file_links SET allowEmbed = 'maybe' WHERE id = ?").run(link)],
  ])('%s: it is left out and keeps its vector, and the rest of the store is queued', async (_what, spoil) => {
    const [spoilt, sound] = [await chunkIn(store), await chunkIn(store)];
    for (const chunk of [spoilt, sound]) await repos().docMountChunks.updateEmbedding(chunk, new Float32Array([0.6, 0.8]));
    const link = index().prepare('SELECT linkId FROM doc_mount_chunks WHERE id = ?').pluck().get(spoilt) as string;
    index().pragma('foreign_keys = OFF');
    spoil(link);
    index().pragma('foreign_keys = ON');
    const warn = jest.spyOn(logger, 'warn');
    try {
      for (const scope of ['mismatched-dim', 'all'] as const) {
        main().exec("DELETE FROM background_jobs WHERE type = 'EMBEDDING_GENERATE'");
        await reindex(scope);
        expect(queued()).toEqual([sound]);
      }
      expect(warn.mock.calls.flatMap(([, context]) => (context as { leftOut?: unknown[] })?.leftOut ?? []))
        .toContainEqual({ part: 'files of document stores whose record is damaged or missing', count: 1, ids: [link] });
    } finally {
      warn.mockRestore();
    }
    await handleEmbeddingGenerate(await jobFor(spoilt));
    expect(sent()).toEqual([]);
    expect(vectorOf(spoilt)).not.toBeNull();
  });
});
