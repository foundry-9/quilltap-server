/**
 * The door for changing one store file (refactor 5.1, S2.P2): it changes the document
 * as it is when the change is written, and never makes one again that is gone.
 */

jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));

import '../../../helpers/real-instance-mocks';
import { applyJob, asPerson, runJob } from '../../../helpers/job-replay';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import {
  deleteDatabaseDocument, editDatabaseDocument, readDatabaseDocument, readDatabaseDocumentIfExists, writeDatabaseDocument,
} from '@/lib/mount-index/database-store';
import { getRepositories } from '@/lib/repositories/factory';

const AT = 'Notes/tides.md';
const append = (line: string) => ({ text }: { text: string }) => `${text}${line}\n`;

let instance: RealInstance;
let store: string;
let counter = 0;

beforeAll(async () => { instance = await startRealInstance('edit-database-document', { template: true }); }, 240_000);
afterAll(async () => { await instance?.stop(); });
beforeEach(async () => {
  counter += 1;
  store = (await getRepositories().docMountPoints.create({
    name: `Shelf ${counter}`, basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [],
    enabled: true, lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never)).id;
  await writeDatabaseDocument(store, AT, 'High water at noon.\n');
  await tick();
});

/** The store keeps milliseconds, so the next save gets a time of its own. */
async function tick(): Promise<void> {
  const now = Date.now();
  while (Date.now() <= now) await new Promise((resolve) => setTimeout(resolve, 1));
}
const text = () => readDatabaseDocumentIfExists(store, AT);

it('writes what the change answers, and says when it was written', async () => {
  const { outcome, mtime } = await editDatabaseDocument(store, AT, append('Low water at six.'));
  expect(outcome).toBe('written');
  expect(await readDatabaseDocument(store, AT)).toMatchObject({ content: 'High water at noon.\nLow water at six.\n', mtime });
});

it.each([['null', () => null], ['the same text', ({ text: same }: { text: string }) => same]])(
  'writes nothing when the change answers %s', async (_case, change) => {
    const { mtime } = await readDatabaseDocument(store, AT);
    expect(await editDatabaseDocument(store, AT, change)).toEqual({ outcome: 'unchanged', mtime });
    expect((await readDatabaseDocument(store, AT)).mtime).toBe(mtime);
  });

it('writes nothing when the change throws', async () => {
  await expect(editDatabaseDocument(store, AT, () => { throw new Error('not what was shown'); })).rejects.toThrow('not what was shown');
  expect(await text()).toBe('High water at noon.\n');
});

it('makes no document where there is none', async () => {
  const change = jest.fn(() => 'new');
  expect(await editDatabaseDocument(store, 'Notes/none.md', change)).toEqual({ outcome: 'absent' });
  expect(change).not.toHaveBeenCalled();
});

it('a failed read is no missing document', async () => {
  const mend = instance.breakTable('doc_mount_documents');
  try {
    await expect(editDatabaseDocument(store, AT, () => 'new')).rejects.toMatchObject({ code: 'READ_FAILED' });
  } finally {
    mend();
  }
  expect(await text()).toBe('High water at noon.\n');
});

describe('while somebody else writes', () => {
  /** Do the `n`th of `acts` just before the store's `n`th write of an edit. */
  function beforeEachWrite(...acts: Array<() => Promise<unknown>>): void {
    const links = getRepositories().docMountFileLinks;
    const real = links.linkDocumentContent.bind(links) as (input: { expectedMtime?: number }) => Promise<never>;
    jest.spyOn(links, 'linkDocumentContent').mockImplementation((async (input: { expectedMtime?: number }) => {
      if (input.expectedMtime !== undefined) await acts.shift()?.();
      return real(input);
    }) as never);
  }
  const rival = (line: string) => async () => { await writeDatabaseDocument(store, AT, `${await text()}${line}\n`); await tick(); };
  afterEach(() => { jest.restoreAllMocks(); });

  it('the change is made on their text', async () => {
    beforeEachWrite(rival('Theirs.'));
    expect((await editDatabaseDocument(store, AT, append('Ours.'))).outcome).toBe('written');
    expect(await text()).toBe('High water at noon.\nTheirs.\nOurs.\n');
  });

  it('a document that is deleted stays deleted', async () => {
    beforeEachWrite(() => deleteDatabaseDocument(store, AT));
    expect(await editDatabaseDocument(store, AT, append('Ours.'))).toEqual({ outcome: 'absent' });
    expect(await text()).toBeNull();
  });

  it('it gives up after the second time, and theirs stands', async () => {
    beforeEachWrite(rival('One.'), rival('Two.'), rival('Three.'));
    await expect(editDatabaseDocument(store, AT, append('Ours.'))).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await text()).toBe('High water at noon.\nOne.\nTwo.\n');
  });
});

describe('in a job', () => {
  it('a second change sees the first, and both are made when the job ends', async () => {
    const { result, writes } = await runJob(async () => {
      const first = await editDatabaseDocument(store, AT, append('One.'));
      const second = await editDatabaseDocument(store, AT, append('Two.'));
      return [first.outcome, second.outcome];
    });
    expect(result).toEqual(['written', 'written']);
    expect(await text()).toBe('High water at noon.\n');
    await applyJob(writes);
    expect(await text()).toBe('High water at noon.\nOne.\nTwo.\n');
  });

  it('a document deleted before the job ends stays deleted', async () => {
    const { writes } = await runJob(async () => {
      await editDatabaseDocument(store, AT, append('One.'));
      await asPerson(() => deleteDatabaseDocument(store, AT));
      await editDatabaseDocument(store, AT, append('Two.'));
    });
    await applyJob(writes);
    expect(await text()).toBeNull();
  });
});
