/**
 * The text extracted from an upload is written only while the link still holds
 * the bytes it was read from (refactor 5.1, S9.P4, L185). A conversion can take
 * long, and the file can be replaced under its id meanwhile. The condition is in
 * the statement that writes, so it holds in the job child too: there the write is
 * buffered, and the parent asks when it applies it.
 *
 * A real instance; only the converter is a stand-in, which a test can hold up.
 */

// Started and not waited for by a write, and it would outlive the suite.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));
jest.mock('@/lib/mount-index/converters', () => ({
  ...jest.requireActual('@/lib/mount-index/converters'),
  convertBufferToPlainText: jest.fn(),
}));

import '../../../helpers/real-instance-mocks';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories, _resetRepositoriesForTesting, provideChildRepositories } from '@/lib/repositories/factory';
import {
  __resetProxyCacheForTesting, flushPendingWrites, getChildRepositoriesProxy, runWithJobScope,
} from '@/lib/background-jobs/child/child-repositories-proxy';
import { applyWritesUnsafe } from '@/lib/background-jobs/host/job-dispatcher';
import { convertBufferToPlainText } from '@/lib/mount-index/converters';
import { reindexSingleFile } from '@/lib/doc-edit/reindex-file';
import { extractBlobText, storeMountFile } from '@/lib/mount-index/store-file';

const PDF = '%PDF-1.4 ';
const FIRST = 'the first survey of the quay';
const SECOND = 'the second survey of the quay, with soundings';

let instance: RealInstance;
let store: string;
let counter = 0;

const repos = () => getRepositories();
const links = () => repos().docMountFileLinks;
const linkOf = async (id: string) => (await links().findByIdWithContent(id))!;
const chunksOf = async (id: string) => (await repos().docMountChunks.findByLinkId(id)).map((chunk) => chunk.content).join('\n');

const upload = (text: string) => storeMountFile({
  mountPointId: store, relativePath: 'quay.pdf', data: Buffer.from(PDF + text), force: true, enqueueEmbedding: false,
});

beforeAll(async () => {
  instance = await startRealInstance('extraction-source');
  provideChildRepositories(getChildRepositoriesProxy);
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

beforeEach(async () => {
  counter += 1;
  jest.mocked(convertBufferToPlainText).mockImplementation(async (bytes) => bytes.toString('latin1').replace(PDF, ''));
  store = (await repos().docMountPoints.create({
    name: `Survey office ${counter}`, basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [],
    enabled: true, lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never)).id;
});

it('an extraction that ends after a newer version was stored leaves the newer text and chunks', async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  let begun = () => {};
  const converting = new Promise<void>((resolve) => { begun = resolve; });
  jest.mocked(convertBufferToPlainText).mockImplementationOnce(async () => {
    begun();
    await held;
    return FIRST;
  });

  const slow = upload(FIRST);
  await converting;
  const { id } = (await links().findByMountPointAndPath(store, 'quay.pdf'))!;
  // Another file holds the first bytes, so their blob outlives the replace.
  await links().addLinkAt(id, { mountPointId: store, relativePath: 'copy.pdf', fileName: 'copy.pdf', folderId: null });
  expect((await upload(SECOND)).linkId).toBe(id);
  await reindexSingleFile(store, 'quay.pdf', '');
  release();
  await slow;
  // The slow upload's own follow-up.
  await reindexSingleFile(store, 'quay.pdf', '');

  expect(await linkOf(id)).toMatchObject({ extractedText: SECOND, extractionStatus: 'converted', plainTextLength: SECOND.length });
  expect(await chunksOf(id)).toBe(SECOND);
});

it('in a job, the parent asks when it applies the write, and a refusal leaves the job\'s other writes alone', async () => {
  const { linkId, blobId } = await upload(FIRST);
  await links().addLinkAt(linkId!, { mountPointId: store, relativePath: 'copy.pdf', fileName: 'copy.pdf', folderId: null });

  process.env.QUILLTAP_JOB_CHILD = '1';
  _resetRepositoriesForTesting();
  __resetProxyCacheForTesting();
  let writes;
  try {
    writes = await runWithJobScope('job-extract', async () => {
      await extractBlobText({
        blobId: blobId!, linkId: linkId!, relativePath: 'quay.pdf', data: Buffer.from(PDF + FIRST), mountPointId: store,
      });
      await repos().docMountPoints.update(store, { name: `Survey office ${counter}, annex` });
      return flushPendingWrites();
    });
  } finally {
    delete process.env.QUILLTAP_JOB_CHILD;
    _resetRepositoriesForTesting();
  }
  expect(writes.map((write) => write.method)).toEqual(['docMountBlobs.updateExtractedText', 'docMountPoints.update']);

  await upload(SECOND);
  await applyWritesUnsafe('job-extract', writes);

  expect(await linkOf(linkId!)).toMatchObject({ extractedText: SECOND, extractionStatus: 'converted' });
  expect((await repos().docMountPoints.findById(store))?.name).toBe(`Survey office ${counter}, annex`);
});
