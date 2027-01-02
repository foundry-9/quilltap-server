/**
 * A restore, an import, Delete All Data and a relink from a backup tell the open
 * windows to read everything again, and say so last (refactor 5.1, S6.P7, L103).
 * The wipe used to announce the emptied lists, and nothing announced what was
 * then written back: a window that read its characters in between kept an empty
 * list. A run that stops halfway has changed things too, so it says the same.
 *
 * On a real instance, with the realtime bus wrapped: what is published, in
 * order, and what a window would read at that moment.
 */

jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
jest.mock('@/lib/terminal/pty-manager', () => ({
  ptyManager: { disposeAllSessions: jest.fn(() => 0), disposeChatSessions: jest.fn(() => 0) },
}));
const mockPublishRealtime = jest.fn();
jest.mock('@/lib/realtime/bus', () => ({
  ...jest.requireActual('@/lib/realtime/bus'),
  publishRealtime: (...args: unknown[]) => mockPublishRealtime(...args),
}));
// Steps that run once rows have been written, made to fail when a test says so.
const mockFailing = { step: null as string | null };
const mockFailAt = (step: string) => {
  if (mockFailing.step === step) throw new Error(`${step} could not be finished`);
};
jest.mock('@/lib/startup/reconcile-embedding-dimensions', () => {
  const actual = jest.requireActual('@/lib/startup/reconcile-embedding-dimensions');
  return { ...actual, reconcileEmbeddingDimensions: async (...args: unknown[]) => { mockFailAt('restore'); return actual.reconcileEmbeddingDimensions(...args); } };
});
jest.mock('@/lib/mount-index/built-in-stores', () => {
  const actual = jest.requireActual('@/lib/mount-index/built-in-stores');
  return { ...actual, ensureBuiltInStoresOrWarning: async (...args: unknown[]) => { mockFailAt('delete'); return actual.ensureBuiltInStoresOrWarning(...args); } };
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import '../../../helpers/real-instance-mocks';
import { withJobsHeld } from '../../../helpers/jobs-held';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { createBackup } from '@/lib/backup/backup-service';
import { deleteAllUserData } from '@/lib/backup/restore/delete-service';
import { restore } from '@/lib/backup/restore/restore';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { getRepositories } from '@/lib/repositories/factory';

let instance: RealInstance;
const zipDirs: string[] = [];
const repos = () => getRepositories();
const announced = () => mockPublishRealtime.mock.calls.map(([topic]) => topic as string);

const DESCRIPTION = 'Winds the station clocks.';
const makeCharacter = async () =>
  (await repos().characters.create({ name: 'Wilhelmina Tock', description: DESCRIPTION } as never)).id;
const backUp = async () => {
  const { zipPath } = await createBackup(SINGLE_USER_ID);
  zipDirs.push(path.dirname(zipPath));
  return zipPath;
};
const exportCharacter = async (id: string) => assembleExportFromStream((async function* () {
  const selection = { type: 'characters', scope: 'selected', selectedIds: [id], includeMemories: false } as never;
  for await (const record of streamExportRecords(selection)) yield JSON.parse(JSON.stringify(record));
})() as never);
const importFile = (file: unknown) => executeImport(
  SINGLE_USER_ID, file as never, { conflictStrategy: 'overwrite', includeMemories: false, includeRelatedEntities: false } as never,
);

/** Runs `work`, and answers the descriptions a window would read at each `all`. */
async function readAtAll(work: () => Promise<unknown>): Promise<Array<Promise<Array<string | null | undefined>>>> {
  const reads: Array<Promise<Array<string | null | undefined>>> = [];
  mockPublishRealtime.mockImplementation((topic: string) => {
    if (topic === 'all') reads.push(repos().characters.findAll().then((rows) => rows.map((row) => row.description)));
  });
  await work();
  return reads;
}

beforeAll(async () => {
  instance = await startRealInstance('whole-instance-writes-announce', { template: true });
}, 240_000);
beforeEach(async () => {
  mockFailing.step = null;
  await withJobsHeld(() => deleteAllUserData());
  mockPublishRealtime.mockReset();
}, 120_000);
afterAll(async () => {
  for (const dir of zipDirs) fs.rmSync(dir, { recursive: true, force: true });
  await instance?.stop();
});

describe('the last thing a whole-instance write says is that everything changed', () => {
  it('after a replace restore, when the vault files are in', async () => {
    await makeCharacter();
    const zip = await backUp();
    mockPublishRealtime.mockReset();

    const reads = await readAtAll(() => restore(zip, { mode: 'replace' }));

    expect(announced().at(-1)).toBe('all');
    expect(announced().filter((topic) => topic === 'all')).toHaveLength(1);
    expect(await reads[0]).toEqual([DESCRIPTION]);
  }, 120_000);

  it('after a restore beside what is here', async () => {
    await makeCharacter();
    const zip = await backUp();
    mockPublishRealtime.mockReset();

    await restore(zip, { mode: 'new-account' });

    expect(announced().at(-1)).toBe('all');
  }, 120_000);

  it('after a restore that stops when the old data is gone', async () => {
    await makeCharacter();
    const zip = await backUp();
    mockPublishRealtime.mockReset();
    mockFailing.step = 'restore';

    await expect(restore(zip, { mode: 'replace' })).rejects.toThrow('restore could not be finished');

    expect(announced().at(-1)).toBe('all');
  }, 120_000);

  it('after Delete All Data, and after one that stops partway', async () => {
    await makeCharacter();
    mockPublishRealtime.mockReset();
    await withJobsHeld(() => deleteAllUserData());
    expect(announced().at(-1)).toBe('all');

    mockPublishRealtime.mockReset();
    mockFailing.step = 'delete';
    await expect(withJobsHeld(() => deleteAllUserData())).rejects.toThrow('delete could not be finished');
    expect(announced().at(-1)).toBe('all');
  }, 120_000);

  it('after an import', async () => {
    const file = await exportCharacter(await makeCharacter());
    mockPublishRealtime.mockReset();

    expect(await importFile(file)).toMatchObject({ success: true });

    expect(announced().at(-1)).toBe('all');
    expect(announced().filter((topic) => topic === 'all')).toHaveLength(1);
  }, 120_000);

  it('after an import that throws', async () => {
    const file = await exportCharacter(await makeCharacter());
    mockPublishRealtime.mockReset();

    // A kind that is not a list stops the run outside every step's own catch.
    await expect(importFile({ ...file, data: null })).rejects.toThrow();

    expect(announced().at(-1)).toBe('all');
  }, 120_000);
});

describe('a run that is refused before it writes says nothing', () => {
  it('a restore in an unknown mode, and one of a file that is no backup', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-no-backup-'));
    zipDirs.push(dir);
    const notABackup = path.join(dir, 'letter.zip');
    fs.writeFileSync(notABackup, 'Dear Aunt Agatha');

    await expect(restore(notABackup, { mode: 'sideways' as never })).rejects.toThrow('Unknown restore mode');
    await expect(restore(notABackup, { mode: 'replace' })).rejects.toThrow();

    expect(announced()).toEqual([]);
  });

  it('an import of a document that is no export', async () => {
    await expect(importFile({ manifest: { format: 'a shopping list' }, data: {} })).rejects.toThrow();
    expect(announced()).toEqual([]);
  });
});
