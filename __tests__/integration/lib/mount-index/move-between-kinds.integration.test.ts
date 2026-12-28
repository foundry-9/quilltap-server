/**
 * A move between a folder-backed and a database-backed store is a copy and then
 * a delete, and what is deleted must be what was copied (S8.P2). The source used
 * to go by its path, so an edit saved while the copy was being stored was
 * deleted with it, and in a folder's move that time is the whole folder's.
 *
 * A real instance and real folders. The change is made at the moment the copy
 * has landed and the source has not gone: `storeMountFile` (into a database)
 * and `processMountFile` (into a folder) are the real ones with a hook behind.
 */

// --- Mocks (hoisted). The block a real-instance suite copies; see
// __tests__/helpers/real-instance.ts.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));
jest.unmock('@/lib/database/manager');
jest.unmock('@/lib/repositories/factory');
jest.unmock('@/lib/plugins/provider-validation');
jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});
jest.mock('@/lib/database/backends/sqlite/protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/protection'),
  startPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/llm-logs-protection'),
  startLLMLogsPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/mount-index-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/mount-index-protection'),
  startMountIndexPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/instance-lock', () => ({
  acquireInstanceLock: jest.fn(),
  releaseActiveInstanceLock: jest.fn(),
  releaseInstanceLock: jest.fn(),
  startLockHeartbeat: jest.fn(),
  stopLockHeartbeat: jest.fn(),
  registerInstanceLockShutdownHandler: jest.fn(),
  InstanceLockError: class InstanceLockError extends Error {},
}));

// Started and not waited for by a write, and it would outlive the suite.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));

// The two writers a move hands its bytes to, with the hook behind each.
const mockCopied = { hook: null as null | ((relativePath: string) => Promise<void>), indexFails: false };
jest.mock('@/lib/mount-index/store-file', () => {
  const actual = jest.requireActual('@/lib/mount-index/store-file');
  return {
    ...actual,
    storeMountFile: async (input: { relativePath: string }) => {
      const stored = await actual.storeMountFile(input);
      await mockCopied.hook?.(input.relativePath);
      return stored;
    },
  };
});
jest.mock('@/lib/mount-index/scanner', () => {
  const actual = jest.requireActual('@/lib/mount-index/scanner');
  return {
    ...actual,
    processMountFile: async (...args: unknown[]) => {
      const outcome = await actual.processMountFile(...args);
      await mockCopied.hook?.(args[2] as string);
      return outcome;
    },
    removeMountFile: async (...args: unknown[]) => {
      if (mockCopied.indexFails) throw new Error('the index is locked');
      return actual.removeMountFile(...args);
    },
  };
});

// The one wait between a database delete's look at the path and the delete itself.
const mockLinted = { hook: null as null | (() => Promise<unknown>) };
jest.mock('@/lib/inventory/title-lint-documents', () => {
  const actual = jest.requireActual('@/lib/inventory/title-lint-documents');
  return {
    ...actual,
    lintInventoryDocumentChange: async (change: { kind: string }) => {
      const afterLint = await actual.lintInventoryDocumentChange(change);
      const hook = change.kind === 'delete' ? mockLinted.hook : null;
      if (hook) mockLinted.hook = null;
      await hook?.();
      return afterLint;
    },
  };
});

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { copyFile, deleteFile, moveFile } from '@/lib/mount-index/file-ops';
import { moveFolder } from '@/lib/mount-index/folder-ops';
import { captionTargetAt, writeCaption } from '@/lib/mount-index/link-caption';
import { scanMountPoint } from '@/lib/mount-index/scanner';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';

const CONFLICT = { name: 'FileOpError', code: 'CONFLICT' };
const PDF = '%PDF-1.4 the harbor survey';
const SURVEY = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>';

let instance: RealInstance;
let root: string;
let shelf: string;
let cellar: string;
let counter = 0;

const makeStore = async (name: string, basePath: string) => (await getRepositories().docMountPoints.create({
  name, basePath, mountType: basePath ? 'filesystem' : 'database', storeType: 'documents',
  includePatterns: [], excludePatterns: [], enabled: true,
  lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
  fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
} as never)).id;

const onShelf = (relativePath: string) => path.join(root, relativePath);
const readShelf = (relativePath: string) => fs.readFile(onShelf(relativePath), 'utf-8').catch(() => null);
const linkAt = (store: string, relativePath: string) =>
  getRepositories().docMountFileLinks.findByMountPointAndPath(store, relativePath);
const readCellar = async (relativePath: string) =>
  (await getRepositories().docMountDocuments.findByMountPointAndPath(cellar, relativePath))?.content ?? null;
const scanShelf = async () => scanMountPoint((await getRepositories().docMountPoints.findById(shelf))!);
const caption = async (store: string, relativePath: string, text: string) => {
  const repos = getRepositories();
  await writeCaption((await captionTargetAt(store, relativePath, repos))!, text, repos);
};
const putInCellar = (relativePath: string, text: string) =>
  storeMountFile({ mountPointId: cellar, relativePath, data: Buffer.from(text), collisionStrategy: 'overwrite', enqueueEmbedding: false });
/** An upload whose bytes the folder store keeps in the database, with nothing on disk. */
const putUpload = (relativePath: string, text: string) => storeMountFile({
  mountPointId: shelf, relativePath, data: Buffer.from(text), originalMimeType: 'image/webp',
  transcodeImages: false, extractText: false, assetStorage: 'database', collisionStrategy: 'overwrite',
});
const readUpload = async (relativePath: string, store = shelf) => {
  const link = await linkAt(store, relativePath);
  return link && (await getRepositories().docMountBlobs.readDataByFileId(link.fileId))?.toString();
};
const toCellar = (sourcePath: string, destPath = sourcePath) => ({ sourceMountPointId: shelf, sourcePath, destMountPointId: cellar, destPath });
const toShelf = (sourcePath: string, destPath = sourcePath) => ({ sourceMountPointId: cellar, sourcePath, destMountPointId: shelf, destPath });

/** Run `change` once, when the copy of `relativePath` has landed. */
function whenCopied(relativePath: string, change: () => Promise<unknown>): void {
  mockCopied.hook = async (at) => {
    if (at !== relativePath) return;
    mockCopied.hook = null;
    await change();
  };
}

beforeAll(async () => {
  instance = await startRealInstance('move-between-kinds');
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

beforeEach(async () => {
  counter += 1;
  mockCopied.hook = null;
  mockCopied.indexFails = false;
  mockLinted.hook = null;
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'move-between-kinds-')));
  shelf = await makeStore(`Shelf ${counter}`, root);
  cellar = await makeStore(`Cellar ${counter}`, '');
});

afterEach(async () => {
  expect(mockCopied.hook).toBeNull();
  expect(mockLinted.hook).toBeNull();
  await fs.rm(root, { recursive: true, force: true });
});

describe('from a folder into the database', () => {
  it('keeps an edit saved while the copy was stored, and takes the copy back', async () => {
    await fs.writeFile(onShelf('plan.md'), 'the first plan');
    await scanShelf();
    whenCopied('plan.md', () => fs.writeFile(onShelf('plan.md'), 'the second plan, longer'));

    await expect(moveFile(toCellar('plan.md'))).rejects.toMatchObject(CONFLICT);

    expect(await readShelf('plan.md')).toBe('the second plan, longer');
    expect(await linkAt(shelf, 'plan.md')).not.toBeNull();
    expect(await linkAt(cellar, 'plan.md')).toBeNull();
  });

  it('keeps an edit an editor saved by replacing the file, of the same size', async () => {
    await fs.writeFile(onShelf('plan.md'), 'plan one');
    whenCopied('plan.md', async () => {
      await fs.writeFile(onShelf('plan.tmp'), 'plan two');
      await fs.rename(onShelf('plan.tmp'), onShelf('plan.md'));
    });

    await expect(moveFile(toCellar('plan.md'))).rejects.toMatchObject(CONFLICT);

    expect(await readShelf('plan.md')).toBe('plan two');
    expect(await linkAt(cellar, 'plan.md')).toBeNull();
  });

  it('keeps an edit made through another name of the file', async () => {
    await fs.writeFile(onShelf('plan.md'), 'the first plan');
    await fs.link(onShelf('plan.md'), onShelf('same-plan.md'));
    whenCopied('plan.md', () => fs.writeFile(onShelf('same-plan.md'), 'the second plan, longer'));

    await expect(moveFile(toCellar('plan.md'))).rejects.toMatchObject(CONFLICT);

    expect(await readShelf('plan.md')).toBe('the second plan, longer');
  });

  it('keeps a caption written meanwhile', async () => {
    await fs.writeFile(onShelf('survey.svg'), SURVEY);
    await scanShelf();
    const link = await linkAt(shelf, 'survey.svg');
    whenCopied('survey.svg', () => getRepositories().docMountFileLinks.update(link!.id, {
      description: 'The harbor, 1924', descriptionUpdatedAt: new Date().toISOString(),
    }));

    await expect(moveFile(toCellar('survey.svg'))).rejects.toMatchObject(CONFLICT);

    expect(await linkAt(shelf, 'survey.svg')).toMatchObject({ id: link!.id, description: 'The harbor, 1924' });
    expect(await readShelf('survey.svg')).toBe(SURVEY);
    expect(await linkAt(cellar, 'survey.svg')).toBeNull();
  });

  it('keeps a new version of an upload that the folder store holds in the database', async () => {
    await putUpload('harbor.webp', 'the harbor');
    whenCopied('night.webp', () => putUpload('harbor.webp', 'the harbor at night'));

    await expect(moveFile(toCellar('harbor.webp', 'night.webp'))).rejects.toMatchObject(CONFLICT);

    expect(await readUpload('harbor.webp')).toBe('the harbor at night');
    expect(await linkAt(cellar, 'night.webp')).toBeNull();
  });

  it.each([
    ['renamed', () => ({ store: shelf, at: 'kept.webp' })],
    ['moved to another folder store', async () => ({ store: await makeStore(`Attic ${counter}`, await fs.mkdtemp(path.join(root, 'attic-'))), at: 'harbor.webp' })],
  ])('leaves such an upload where it is when it was %s meanwhile', async (_how, place) => {
    await putUpload('harbor.webp', 'the harbor');
    const { id } = (await linkAt(shelf, 'harbor.webp'))!;
    const { store, at } = await place();
    whenCopied('night.webp', () => moveFile({ sourceMountPointId: shelf, sourcePath: 'harbor.webp', destMountPointId: store, destPath: at }));

    await expect(moveFile(toCellar('harbor.webp', 'night.webp'))).rejects.toMatchObject(CONFLICT);

    expect((await linkAt(store, at))?.id).toBe(id);
    expect(await readUpload(at, store)).toBe('the harbor');
    expect(await linkAt(cellar, 'night.webp')).toBeNull();
  });

  it('does not bring back a file that was deleted meanwhile', async () => {
    await fs.writeFile(onShelf('plan.md'), 'the first plan');
    whenCopied('plan.md', () => fs.unlink(onShelf('plan.md')));

    await expect(moveFile(toCellar('plan.md'))).rejects.toMatchObject(CONFLICT);

    expect(await linkAt(cellar, 'plan.md')).toBeNull();
  });
});

describe('from the database into a folder', () => {
  it('keeps an edit saved while the copy was written, and takes the copy back', async () => {
    await putInCellar('plan.md', 'the first plan');
    const { id } = (await linkAt(cellar, 'plan.md'))!;
    whenCopied('plan.md', () => writeDatabaseDocument(cellar, 'plan.md', 'the second plan'));

    await expect(moveFile(toShelf('plan.md'))).rejects.toMatchObject(CONFLICT);

    expect(await readCellar('plan.md')).toBe('the second plan');
    expect((await linkAt(cellar, 'plan.md'))?.id).toBe(id);
    expect(await readShelf('plan.md')).toBeNull();
    expect(await linkAt(shelf, 'plan.md')).toBeNull();
  });

  it('keeps a caption written meanwhile', async () => {
    await putInCellar('survey.pdf', PDF);
    whenCopied('survey.pdf', () => caption(cellar, 'survey.pdf', 'The harbor, 1924'));

    await expect(moveFile(toShelf('survey.pdf'))).rejects.toMatchObject(CONFLICT);

    expect(await linkAt(cellar, 'survey.pdf')).toMatchObject({ description: 'The harbor, 1924' });
    expect(await readShelf('survey.pdf')).toBeNull();
  });

  it('keeps a file that took the path after the source was deleted', async () => {
    await putInCellar('plan.md', 'the first plan');
    whenCopied('plan.md', async () => {
      await deleteFile({ mountPointId: cellar, relativePath: 'plan.md' });
      await writeDatabaseDocument(cellar, 'plan.md', 'somebody else\'s plan');
    });

    await expect(moveFile(toShelf('plan.md'))).rejects.toMatchObject(CONFLICT);

    expect(await readCellar('plan.md')).toBe('somebody else\'s plan');
    expect(await readShelf('plan.md')).toBeNull();
  });

  it('does not leave a second copy when the source was renamed meanwhile', async () => {
    await putInCellar('plan.md', 'the first plan');
    whenCopied('plan.md', () => moveFile({ sourceMountPointId: cellar, sourcePath: 'plan.md', destMountPointId: cellar, destPath: 'old.md' }));

    await expect(moveFile(toShelf('plan.md'))).rejects.toMatchObject(CONFLICT);

    expect(await readCellar('old.md')).toBe('the first plan');
    expect(await readShelf('plan.md')).toBeNull();
  });

  it('keeps a file that was renamed after its path was looked up and before the delete', async () => {
    const tool = 'Tools/lamp.tool.json';
    await putInCellar(tool, '{}');
    mockLinted.hook = () => moveFile({ sourceMountPointId: cellar, sourcePath: tool, destMountPointId: cellar, destPath: 'lamp.json' });

    await expect(moveFile(toShelf(tool))).rejects.toMatchObject(CONFLICT);

    expect(await readCellar('lamp.json')).toBe('{}');
    expect(await readShelf(tool)).toBeNull();
  });
});

describe('a folder', () => {
  it('leaves an upload that was renamed while the files after it were copied', async () => {
    await putUpload('trip/a.webp', 'the harbor');
    await putUpload('trip/b.webp', 'the pier');
    whenCopied('trip/b.webp', () => moveFile({ sourceMountPointId: shelf, sourcePath: 'trip/a.webp', destMountPointId: shelf, destPath: 'kept.webp' }));

    await expect(moveFolder({ mountPointId: shelf, fromPath: 'trip', destMountPointId: cellar, toPath: 'trip' }))
      .rejects.toMatchObject(CONFLICT);

    expect(await readUpload('kept.webp')).toBe('the harbor');
    expect(await readUpload('trip/b.webp')).toBe('the pier');
    expect(await linkAt(cellar, 'trip/a.webp')).toBeNull();
    expect(await linkAt(cellar, 'trip/b.webp')).toBeNull();
  });

  it('keeps an edit of its second file, saved while the third was copied into the database', async () => {
    await fs.mkdir(onShelf('trip'));
    for (const name of ['a', 'b', 'c']) await fs.writeFile(onShelf(`trip/${name}.md`), `page ${name}`);
    await scanShelf();
    whenCopied('trip/c.md', () => fs.writeFile(onShelf('trip/b.md'), 'page b, revised'));

    const failure = await moveFolder({ mountPointId: shelf, fromPath: 'trip', destMountPointId: cellar, toPath: 'trip' })
      .then(() => null, (err: unknown) => err as Error);

    // The first file had gone over already and stays there; the message names it.
    expect(failure).toMatchObject({ ...CONFLICT, message: expect.stringContaining('trip/a.md') });
    expect(await readCellar('trip/a.md')).toBe('page a');
    expect(await readShelf('trip/b.md')).toBe('page b, revised');
    expect(await readShelf('trip/c.md')).toBe('page c');
    expect(await linkAt(cellar, 'trip/b.md')).toBeNull();
    expect(await linkAt(cellar, 'trip/c.md')).toBeNull();
  });

  it('keeps an edit of its first file, saved while the second was written to disk', async () => {
    for (const name of ['a', 'b']) await putInCellar(`trip/${name}.md`, `page ${name}`);
    whenCopied('trip/b.md', () => writeDatabaseDocument(cellar, 'trip/a.md', 'page a, revised'));

    await expect(moveFolder({ mountPointId: cellar, fromPath: 'trip', destMountPointId: shelf, toPath: 'trip' }))
      .rejects.toMatchObject(CONFLICT);

    expect(await readCellar('trip/a.md')).toBe('page a, revised');
    expect(await readCellar('trip/b.md')).toBe('page b');
    expect(await readShelf('trip/a.md')).toBeNull();
    expect(await readShelf('trip/b.md')).toBeNull();

    // Nothing is left in the way of the next try.
    await moveFolder({ mountPointId: cellar, fromPath: 'trip', destMountPointId: shelf, toPath: 'trip' });
    expect(await readShelf('trip/a.md')).toBe('page a, revised');
    expect(await linkAt(cellar, 'trip/a.md')).toBeNull();
  });
});

describe('the copy that a refused move takes back', () => {
  it('stays in the database when it was edited there meanwhile', async () => {
    await fs.writeFile(onShelf('plan.md'), 'the first plan');
    whenCopied('plan.md', async () => {
      await fs.writeFile(onShelf('plan.md'), 'the second plan, longer');
      await writeDatabaseDocument(cellar, 'plan.md', 'an edit of the copy');
    });

    await expect(moveFile(toCellar('plan.md'))).rejects.toMatchObject(CONFLICT);

    expect(await readShelf('plan.md')).toBe('the second plan, longer');
    expect(await readCellar('plan.md')).toBe('an edit of the copy');
  });

  it('stays on disk when it was edited there meanwhile', async () => {
    await putInCellar('plan.md', 'the first plan');
    whenCopied('plan.md', async () => {
      await writeDatabaseDocument(cellar, 'plan.md', 'the second plan');
      await fs.writeFile(onShelf('plan.md'), 'an edit of the copy');
    });

    await expect(moveFile(toShelf('plan.md'))).rejects.toMatchObject(CONFLICT);

    expect(await readCellar('plan.md')).toBe('the second plan');
    expect(await readShelf('plan.md')).toBe('an edit of the copy');
  });
});

describe('a step that fails after the source has gone from disk', () => {
  it('does not take back the only copy when the index entry cannot be dropped', async () => {
    await fs.writeFile(onShelf('plan.md'), 'the first plan');
    await scanShelf();
    mockCopied.indexFails = true;

    await moveFile(toCellar('plan.md'));

    expect(await readShelf('plan.md')).toBeNull();
    expect(await readCellar('plan.md')).toBe('the first plan');
  });
});

describe('a move that nothing disturbs', () => {
  it('still goes both ways, and its next save and move are not refused', async () => {
    await fs.writeFile(onShelf('plan.md'), 'the first plan');
    await scanShelf();
    await moveFile(toCellar('plan.md'));
    expect(await readShelf('plan.md')).toBeNull();
    expect(await linkAt(shelf, 'plan.md')).toBeNull();

    await writeDatabaseDocument(cellar, 'plan.md', 'the second plan');
    await moveFile(toShelf('plan.md'));
    expect(await linkAt(cellar, 'plan.md')).toBeNull();
    expect(await readShelf('plan.md')).toBe('the second plan');
  });

  it('moves an empty file, and one with a caption into the database', async () => {
    await fs.writeFile(onShelf('empty.md'), '');
    await fs.writeFile(onShelf('survey.svg'), SURVEY);
    await scanShelf();
    await getRepositories().docMountFileLinks.update((await linkAt(shelf, 'survey.svg'))!.id, {
      description: 'The harbor, 1924', descriptionUpdatedAt: new Date().toISOString(),
    });

    await moveFile(toCellar('empty.md'));
    await moveFile(toCellar('survey.svg'));

    expect(await readCellar('empty.md')).toBe('');
    expect(await linkAt(cellar, 'survey.svg')).toMatchObject({ description: 'The harbor, 1924' });
    expect(await fs.readdir(root)).toEqual([]);
  });

  it('is not refused for a save of the same text, and a copy is not refused for any', async () => {
    await putInCellar('plan.md', 'the first plan');
    whenCopied('plan.md', () => writeDatabaseDocument(cellar, 'plan.md', 'the first plan'));
    await moveFile(toShelf('plan.md'));
    expect(await linkAt(cellar, 'plan.md')).toBeNull();

    whenCopied('copy.md', () => fs.writeFile(onShelf('plan.md'), 'the second plan, longer'));
    await copyFile(toCellar('plan.md', 'copy.md'));
    expect(await readCellar('copy.md')).toBe('the first plan');
    expect(await readShelf('plan.md')).toBe('the second plan, longer');
  });
});
