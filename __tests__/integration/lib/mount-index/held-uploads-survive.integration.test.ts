/**
 * An upload in a folder-backed store can have its only bytes in the database,
 * with nothing on disk to show for it. Whatever looks at the disk must not take
 * those bytes away: a scan that finds no file at the path, or another program's
 * file there (S9.P2).
 *
 * A real instance and real folders. A race is made with a hook at the wait it
 * needs: the scan's list of the index, the look at the store's folder before an
 * entry goes, and the reading of a file's text.
 */

import '../../../helpers/real-instance-mocks';

// Each case builds a store on disk and scans it. Alone the file takes 21 s; beside
// other test runs on a loaded machine single cases passed the default 30 s.
jest.setTimeout(120_000);

// Started and not waited for by a write, and it would outlive the suite.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));

// A conversion starts the store's watcher and does not wait for it.
jest.mock('@/lib/mount-index/watcher', () => ({
  ...jest.requireActual('@/lib/mount-index/watcher'),
  refreshMountPoint: jest.fn(async () => undefined),
}));

type Hook = (() => Promise<unknown>) | null;
const mockWaits: { listed: Hook; lookedAtFolder: Hook; read: Hook } = { listed: null, lookedAtFolder: null, read: null };
/** Run a hook once. */
async function mockRun(name: keyof typeof mockWaits) {
  const hook = mockWaits[name];
  mockWaits[name] = null;
  await hook?.();
}
// A PDF here is its own text; reading one is the wait.
jest.mock('@/lib/mount-index/converters', () => ({
  ...jest.requireActual('@/lib/mount-index/converters'),
  convertBufferToPlainText: async (bytes: Buffer) => {
    const text = bytes.toString('utf-8');
    await mockRun('read');
    return text;
  },
}));
jest.mock('@/lib/mount-index/base-path-availability', () => {
  const actual = jest.requireActual('@/lib/mount-index/base-path-availability');
  return {
    ...actual,
    checkBasePathAvailability: async (basePath: string) => {
      const answer = await actual.checkBasePathAvailability(basePath);
      await mockRun('lookedAtFolder');
      return answer;
    },
    assertBasePathAvailable: async (basePath: string) => {
      await actual.assertBasePathAvailable(basePath);
      await mockRun('lookedAtFolder');
    },
  };
});

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { sqliteError } from '../../../helpers/sqlite-fault';
import { whileReadsFail } from '../../../helpers/failing-reads';
import { letRefreshesEnd } from '../../helpers/background-work';
import { getRepositories } from '@/lib/repositories/factory';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';
import { convertStoreToDatabase, deconvertStoreToFilesystem } from '@/lib/mount-index/store-admin';
import { changeFolderStoreIndexOnHost } from '@/lib/mount-index/folder-store-index';
import { deleteStoredFile, deleteStoreFileAtPath } from '@/lib/files/delete-stored-file';
import { replaceStoredFile } from '@/lib/files/replace-stored-file';
import { copyFile, deleteFile, linkFile, moveFile, writeFile } from '@/lib/mount-index/file-ops';
import { copyFolder, deleteFolder, moveFolder } from '@/lib/mount-index/folder-ops';
import { processMountFile, scanMountPoint } from '@/lib/mount-index/scanner';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { sha256OfString } from '@/lib/utils/sha256';

let instance: RealInstance;
let root: string;
let shelf: string;
let counter = 0;

const makeStore = async (name: string, basePath: string, more: object = {}) => (await getRepositories().docMountPoints.create({
  name, basePath, mountType: basePath ? 'filesystem' : 'database', storeType: 'documents',
  includePatterns: [], excludePatterns: [], enabled: true,
  lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
  fileCount: 0, chunkCount: 0, totalSizeBytes: 0, ...more,
} as never)).id;

const storeRow = async (id = shelf) => (await getRepositories().docMountPoints.findById(id))!;
const onShelf = (relativePath: string) => path.join(root, relativePath);
const linkAt = (relativePath: string, store = shelf) =>
  getRepositories().docMountFileLinks.findByMountPointAndPath(store, relativePath);
const scan = async (store = shelf) => scanMountPoint(await storeRow(store));
const MIME: Record<string, string> = { '.pdf': 'application/pdf', '.md': 'text/markdown', '.webp': 'image/webp' };
/** An upload whose bytes the folder store keeps in the database, with nothing on disk. */
const putUpload = (relativePath: string, bytes: string) => storeMountFile({
  mountPointId: shelf, relativePath, data: Buffer.from(bytes),
  originalMimeType: MIME[path.extname(relativePath)],
  transcodeImages: false, extractText: false, treatNativeTextAsDocument: false,
  assetStorage: 'database', collisionStrategy: 'overwrite',
});
/** The bytes the database holds for an entry, by the entry's id. */
const heldBytes = async (linkId: string) => {
  const link = await getRepositories().docMountFileLinks.findByIdWithContent(linkId);
  return link && ((await getRepositories().docMountBlobs.readDataByFileId(link.fileId))?.toString() ?? null);
};
const chunksOf = async (linkId: string) =>
  (await getRepositories().docMountChunks.findByLinkId(linkId)).map((chunk) => chunk.content).join('\n');

const useTool = async (name: string, input: object) => await executeDocEditTool(
  name as never, { scope: 'document_store', mount_point: shelf, ...input } as never, { userId: 'user-1', operatorOverride: true } as never,
) as { success: boolean; error?: string; formattedText?: string };
const onDisk = (relativePath: string) => fs.readFile(onShelf(relativePath), 'utf-8').catch(() => null);
/** An upload, and another program's file at its path. Answers the upload's entry. */
const putBoth = async (name: string, onDiskText = 'another map') => {
  await putUpload(name, 'the uploaded map');
  await fs.mkdir(path.dirname(onShelf(name)), { recursive: true });
  await fs.writeFile(onShelf(name), onDiskText);
  return (await linkAt(name))!;
};
const expectUploadAt = async (name: string, id: string) => {
  expect(await linkAt(name)).toMatchObject({ id, source: 'database' });
  expect(await heldBytes(id)).toBe('the uploaded map');
};

/**
 * Run `operation` with its first read of the store's row or of the index failing,
 * then its second, and so on until it makes no more of them. The read fails beneath
 * the repository's own fallback, which answers "nothing there" unless it was asked
 * strictly. Reads made once `isDone` says that the operation has changed the disk
 * are left alone.
 */
const failEachRead = async (
  prepare: (name: string) => Promise<string>,
  operation: (name: string, id: string) => Promise<unknown>,
  check: (name: string, id: string, answer: unknown) => Promise<void>,
  { file = 'map.pdf', isDone = async () => false }: { file?: string; isDone?: (name: string) => Promise<boolean> } = {},
) => {
  const { docMountFileLinks, docMountPoints } = getRepositories();
  const reading: Array<[object, string]> = [[docMountFileLinks, 'queryJoined'], [docMountPoints, 'getCollection']];
  let failed = 0;
  // The run with no read left to fail is the last one.
  for (let nth = 1, isLast = false; !isLast; nth++) {
    const name = `maps-${nth}/${file}`;
    const id = await prepare(name);
    let reads = 0;
    const spies = reading.map(([repository, method]) => {
      const target = repository as Record<string, (...args: unknown[]) => Promise<unknown>>;
      const read = target[method].bind(repository);
      return jest.spyOn(target, method).mockImplementation(async (...args) => {
        if (await isDone(name)) return read(...args);
        reads += 1;
        if (reads === nth) throw sqliteError('SQLITE_IOERR');
        return read(...args);
      });
    });
    const answer = await operation(name, id).catch((error: unknown) => ({ refused: String(error) }));
    spies.forEach((spy) => spy.mockRestore());
    isLast = reads < nth;
    if (!isLast) failed += 1;
    try {
      await check(name, id, answer);
    } catch (error) {
      throw new Error(`With read ${nth} failing the answer was ${JSON.stringify(answer)}: ${String(error)}`);
    }
  }
  expect(failed).toBeGreaterThan(0);
};

beforeAll(async () => {
  instance = await startRealInstance('held-uploads-survive');
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

beforeEach(async () => {
  counter += 1;
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'held-uploads-survive-')));
  shelf = await makeStore(`Shelf ${counter}`, root);
});

afterEach(async () => {
  jest.restoreAllMocks();
  expect(mockWaits).toEqual({ listed: null, lookedAtFolder: null, read: null });
  await fs.rm(root, { recursive: true, force: true });
});

describe('L174: an upload stored while the disk is looked at', () => {
  const uploaded = async () => {
    const link = await linkAt('map.pdf');
    expect(link).toMatchObject({ source: 'database' });
    expect(await heldBytes(link!.id)).toBe('the new map');
  };

  /** `map.pdf` was indexed, and was deleted while nothing watched. */
  const indexedAndGone = async () => {
    await fs.writeFile(onShelf('map.pdf'), 'the old map');
    await scan();
    await fs.unlink(onShelf('map.pdf'));
  };

  it('is kept by a scan that had listed the index before', async () => {
    await indexedAndGone();
    const { docMountFiles } = getRepositories();
    const list = docMountFiles.findByMountPointId.bind(docMountFiles);
    mockWaits.listed = () => putUpload('map.pdf', 'the new map');
    jest.spyOn(docMountFiles, 'findByMountPointId').mockImplementation(async (id: string) => {
      const rows = await list(id);
      await mockRun('listed');
      return rows;
    });

    const result = await scan();

    await uploaded();
    expect(result).toMatchObject({ filesDeleted: 0 });
  });

  it('is kept when it comes after the scan has asked the disk for the last time', async () => {
    await indexedAndGone();
    const { docMountFiles } = getRepositories();
    const list = docMountFiles.findByMountPointId.bind(docMountFiles);
    jest.spyOn(docMountFiles, 'findByMountPointId').mockImplementation(async (id: string) => {
      const rows = await list(id);
      mockWaits.lookedAtFolder = () => putUpload('map.pdf', 'the new map');
      return rows;
    });

    const result = await scan();

    await uploaded();
    expect(result).toMatchObject({ filesDeleted: 0 });
  });

  it('is told from a file that is simply gone, whose entry still goes', async () => {
    await indexedAndGone();
    expect(await scan()).toMatchObject({ filesDeleted: 1 });
    expect(await linkAt('map.pdf')).toBeNull();
  });
});

describe('L179: a file that another program puts at the path of an upload', () => {
  it.each(['map.pdf', 'map.md', 'map.webp'])('leaves the upload its entry and its bytes, and the scan names it: %s', async (name) => {
    await putUpload(name, 'the uploaded map');
    const { id } = (await linkAt(name))!;
    await fs.writeFile(onShelf(name), 'another map');

    for (const time of ['first', 'second']) {
      const result = await scan();
      expect({ time, held: await heldBytes(id) }).toEqual({ time, held: 'the uploaded map' });
      expect({ time, errors: result.errors }).toEqual({ time, errors: [expect.stringContaining(name)] });
      expect(result).toMatchObject({ filesNew: 0, filesModified: 0, filesDeleted: 0 });
    }

    expect(await linkAt(name)).toMatchObject({ id, source: 'database' });
    expect(await fs.readFile(onShelf(name), 'utf-8')).toBe('another map');
  });

  it('gives the entry to a file with the same bytes, caption and all', async () => {
    await putUpload('map.pdf', 'the uploaded map');
    const { id } = (await linkAt('map.pdf'))!;
    await getRepositories().docMountFileLinks.update(id, { description: 'The harbor, 1924' });
    await fs.writeFile(onShelf('map.pdf'), 'the uploaded map');

    expect(await scan()).toMatchObject({ errors: [] });

    expect(await linkAt('map.pdf')).toMatchObject({ id, source: 'filesystem', description: 'The harbor, 1924' });
    expect(await chunksOf(id)).toContain('the uploaded map');
    expect(await scan()).toMatchObject({ filesNew: 0, filesModified: 0, errors: [] });
  });

  it('never opens a closed entry when the same bytes come on disk', async () => {
    await putUpload('map.pdf', 'the uploaded map');
    const { id } = (await linkAt('map.pdf'))!;
    const closed = { allowEmbed: false, allowCharacterRead: false, allowCharacterWrite: false };
    await getRepositories().docMountFileLinks.updatePolicyFlags(id, closed);
    await fs.writeFile(onShelf('map.pdf'), 'the uploaded map');

    await scan();

    expect(await linkAt('map.pdf')).toMatchObject({ id, source: 'filesystem', ...closed });
  });

  it('leaves alone an upload stored while the file\'s text was read', async () => {
    await fs.writeFile(onShelf('map.pdf'), 'the old map');
    await scan();
    await fs.writeFile(onShelf('map.pdf'), 'another map');
    // The person deletes the file and uploads theirs.
    mockWaits.read = async () => {
      await fs.unlink(onShelf('map.pdf'));
      await putUpload('map.pdf', 'the uploaded map');
    };

    expect(await processMountFile(await storeRow(), onShelf('map.pdf'), 'map.pdf')).toEqual({ status: 'beside-upload' });

    const { id } = (await linkAt('map.pdf'))!;
    expect(await heldBytes(id)).toBe('the uploaded map');
    expect(await chunksOf(id)).not.toContain('another map');
  });

  // Root can read any file.
  (process.getuid?.() === 0 ? it.skip : it)('does not mark the upload as failed when the file cannot be read', async () => {
    await putUpload('map.pdf', 'the uploaded map');
    const before = (await linkAt('map.pdf'))!;
    await fs.writeFile(onShelf('map.pdf'), 'another map');
    await fs.chmod(onShelf('map.pdf'), 0o000);

    expect((await scan()).errors).toEqual([expect.stringContaining('map.pdf')]);

    expect(await linkAt('map.pdf')).toEqual(before);
  });
});

describe('a delete at a path that a file on disk and an upload both have', () => {
  it.each(['map.pdf', 'map.md', 'map.webp'])('removes the file, which is what the path shows, and then the upload: %s', async (name) => {
    const { id } = await putBoth(name);
    await scan();

    expect(await deleteFile({ mountPointId: shelf, relativePath: name })).toMatchObject({ deleted: true, uploadKept: true });
    expect(await onDisk(name)).toBeNull();
    await expectUploadAt(name, id);
    expect((await scan()).errors).toEqual([]);

    const second = await deleteFile({ mountPointId: shelf, relativePath: name });
    expect(second).toMatchObject({ deleted: true });
    expect(second).not.toHaveProperty('uploadKept');
    expect(await linkAt(name)).toBeNull();
  });

  it('says so to the store browser and the command line, and asks nothing about the uses of the upload', async () => {
    const { id } = await putBoth('map.pdf');
    expect(await deleteStoreFileAtPath(shelf, 'map.pdf', { dissociate: true })).toEqual({
      status: 'deleted-unindexed', mountPointId: shelf, relativePath: 'map.pdf', uploadKept: true,
    });
    await expectUploadAt('map.pdf', id);
  });

  it('says so to a character that deletes it with a document tool', async () => {
    const { id } = await putBoth('map.md');
    const first = await useTool('doc_delete_file', { path: 'map.md' });
    expect(first).toMatchObject({ success: true, formattedText: expect.stringContaining('uploaded file') });
    expect(await onDisk('map.md')).toBeNull();
    await expectUploadAt('map.md', id);

    const second = await useTool('doc_delete_file', { path: 'map.md' });
    expect(second).toMatchObject({ success: true, formattedText: 'Deleted file: map.md' });
    expect(await linkAt('map.md')).toBeNull();
  });

  // Root can read any file.
  (process.getuid?.() === 0 ? it.skip : it)('keeps the upload when the file cannot be read to compare them', async () => {
    const { id } = await putBoth('map.pdf', 'the uploaded map');
    await fs.chmod(onShelf('map.pdf'), 0o000);
    expect(await deleteFile({ mountPointId: shelf, relativePath: 'map.pdf' })).toMatchObject({ uploadKept: true });
    expect(await onDisk('map.pdf')).toBeNull();
    await expectUploadAt('map.pdf', id);
  });

  it('removes both when they have the same bytes', async () => {
    await putBoth('map.pdf', 'the uploaded map');
    expect(await deleteFile({ mountPointId: shelf, relativePath: 'map.pdf' })).toEqual({ deleted: true, mountPointId: shelf, path: 'map.pdf' });
    expect(await onDisk('map.pdf')).toBeNull();
    expect(await linkAt('map.pdf')).toBeNull();
  });

  it.each<[string, (id: string) => Promise<unknown>]>([
    ['by its id', (id) => deleteStoredFile(id)],
    ['by the blob route', () => deleteStoreFileAtPath(shelf, 'map.pdf', { asBlob: true })],
    ['as a blob', () => useTool('doc_delete_blob', { path: 'map.pdf' })],
  ])('removes only the upload when it is the upload that is named, %s', async (_how, remove) => {
    const { id } = await putBoth('map.pdf');
    await remove(id);
    expect(await getRepositories().docMountFileLinks.findByIdWithContent(id)).toBeNull();
    expect(await onDisk('map.pdf')).toBe('another map');
    expect(await scan()).toMatchObject({ filesNew: 1, errors: [] });
  });

  it('and an upload that replaces one of them replaces the one it names', async () => {
    const { id } = await putBoth('map.pdf');
    await replaceStoredFile(id, {
      content: Buffer.from('a better map'), contentType: 'application/pdf', filename: 'map.pdf', category: 'DOCUMENT', addSubjects: [], addTags: [],
    } as never);
    expect(await onDisk('map.pdf')).toBe('another map');
    expect(await linkAt('map.pdf')).toMatchObject({ id, source: 'database' });
    expect(await heldBytes(id)).toBe('a better map');
  });

  it('is refused for the folder of the two, as for any file that the store does not index', async () => {
    const { id } = await putBoth('maps/map.pdf');
    await fs.writeFile(onShelf('maps/other.md'), 'other');
    await scan();
    const cellar = await makeStore(`Cellar ${counter}`, '');

    await expect(deleteFolder({ mountPointId: shelf, relativePath: 'maps', recursive: true })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(moveFolder({ mountPointId: shelf, fromPath: 'maps', destMountPointId: cellar, toPath: 'maps' })).rejects.toMatchObject({ code: 'CONFLICT' });

    expect(await onDisk('maps/map.pdf')).toBe('another map');
    expect(await onDisk('maps/other.md')).toBe('other');
    await expectUploadAt('maps/map.pdf', id);
  });
});

describe('an operation whose reads of the store and the index fail, each in its turn', () => {
  const bothPut = async (name: string) => (await putBoth(name)).id;

  it.each<[string, (relativePath: string) => Promise<unknown>]>([
    ['deleteFile', (relativePath) => deleteFile({ mountPointId: shelf, relativePath })],
    ['deleteStoreFileAtPath', (relativePath) => deleteStoreFileAtPath(shelf, relativePath)],
  ])('never takes the upload for the file, nor both: %s', async (_door, remove) => {
    await failEachRead(bothPut, remove, async (name, id, answer) => {
      await expectUploadAt(name, id);
      const { deleted, status } = answer as { deleted?: boolean; status?: string };
      if (deleted || status?.startsWith('deleted')) {
        expect(answer).toMatchObject({ uploadKept: true });
        expect(await onDisk(name)).toBeNull();
      } else {
        expect(await onDisk(name)).toBe('another map');
      }
    });
  });

  it('never takes the file for the upload that was named by its id', async () => {
    await failEachRead(bothPut, (_name, id) => deleteStoredFile(id), async (name, id, answer) => {
      expect(await onDisk(name)).toBe('another map');
      if (await linkAt(name)) {
        expect(answer).toHaveProperty('refused');
        await expectUploadAt(name, id);
      } else {
        expect(answer).toMatchObject({ status: 'deleted' });
      }
    });
  });

  it('refuses the folder of the two', async () => {
    const remove = (name: string) => deleteFolder({ mountPointId: shelf, relativePath: path.posix.dirname(name), recursive: true });
    await failEachRead(bothPut, remove, async (name, id, answer) => {
      expect(answer).toHaveProperty('refused');
      expect(await onDisk(name)).toBe('another map');
      await expectUploadAt(name, id);
    });
  });

  it('does not say that a folder is gone while an upload is still in it', async () => {
    const uploadAlone = async (name: string) => {
      await putUpload(name, 'the uploaded map');
      return (await linkAt(name))!.id;
    };
    const remove = (name: string) => deleteFolder({ mountPointId: shelf, relativePath: path.posix.dirname(name), recursive: true });
    await failEachRead(uploadAlone, remove, async (name, id, answer) => {
      // A read for the folder itself that fails after the upload has gone ends it too: the folder is still there.
      if ('refused' in (answer as object)) {
        if (await linkAt(name)) await expectUploadAt(name, id);
      } else {
        expect(answer).toMatchObject({ deletedFiles: 1 });
        expect(await linkAt(name)).toBeNull();
      }
    });
  });

  it('leaves the upload at its path when the file is moved', async () => {
    const move = (name: string) => moveFile({
      sourceMountPointId: shelf, sourcePath: name, destMountPointId: shelf, destPath: name.replace('map.pdf', 'other.pdf'),
    });
    await failEachRead(bothPut, move, async (name, id, answer) => {
      await expectUploadAt(name, id);
      const isMoved = await onDisk(name.replace('map.pdf', 'other.pdf')) === 'another map';
      expect('refused' in (answer as object)).toBe(!isMoved);
    });
  });

  it.each<[string, (name: string) => Promise<unknown>]>([
    ['a document tool', (name) => useTool('doc_write_file', { path: name, content: 'a better map' })],
    ['the command line', (name) => writeFile({ mountPointId: shelf, relativePath: name, data: Buffer.from('a better map'), force: true })],
  ])('refuses a write by %s, or gives the entry of the upload to the file', async (_who, write) => {
    // The file a deconversion wrote out: the entry stands for both.
    const samePut = async (name: string) => (await putBoth(name, 'the uploaded map')).id;
    await failEachRead(samePut, write, async (name, id, answer) => {
      const { refused, success } = answer as { refused?: string; success?: boolean };
      if (refused || success === false) {
        expect(await onDisk(name)).toBe('the uploaded map');
        await expectUploadAt(name, id);
      } else {
        await letRefreshesEnd();
        expect(await onDisk(name)).toBe('a better map');
        expect(await linkAt(name)).toMatchObject({ id, source: 'filesystem' });
      }
    }, { file: 'map.md', isDone: async (name) => await onDisk(name) === 'a better map' });
  });

  it('never takes the upload along with a file that a document tool deletes or moves', async () => {
    await failEachRead(bothPut, (name) => useTool('doc_delete_file', { path: name }), async (name, id, answer) => {
      await expectUploadAt(name, id);
      expect(await onDisk(name)).toBe((answer as { success?: boolean }).success ? null : 'another map');
    });
    await failEachRead(async (name) => (await putBoth(`more-${name}`)).id, (name) => useTool('doc_move_file', { path: `more-${name}`, new_path: `more-${name}.old.pdf` }),
      async (name, id) => expectUploadAt(`more-${name}`, id));
  });

  it('never puts a new file or a folder where an upload is', async () => {
    const uploadAlone = async (name: string) => {
      await putUpload(name, 'the uploaded map');
      return (await linkAt(name))!.id;
    };
    await failEachRead(uploadAlone, (name) => useTool('doc_write_file', { path: `${name}/notes.md`, content: 'below' }), async (name, id) => {
      expect(await onDisk(`${name}/notes.md`)).toBeNull();
      await expectUploadAt(name, id);
    });
    const other = async (name: string) => {
      await fs.writeFile(onShelf(path.posix.basename(name)), 'another map');
      return uploadAlone(`put/${name}`);
    };
    const copy = (name: string) => copyFile({
      sourceMountPointId: shelf, sourcePath: path.posix.basename(name), destMountPointId: shelf, destPath: `put/${name}`,
    });
    await failEachRead(other, copy, async (name, id) => {
      expect(await onDisk(`put/${name}`)).toBeNull();
      await expectUploadAt(`put/${name}`, id);
    });
  });
});

describe('a change that was made, when a step after it fails', () => {
  /** An indexed file on disk with a caption, in a folder of its own. */
  const fileAlone = async (name: string) => {
    await fs.mkdir(path.dirname(onShelf(name)), { recursive: true });
    await fs.writeFile(onShelf(name), 'the old map');
    await processMountFile(await storeRow(), onShelf(name), name);
    return (await linkAt(name))!.id;
  };
  const isRefused = (answer: unknown) => 'refused' in (answer as object) || (answer as { success?: boolean }).success === false;

  it.each<[string, (name: string, id: string) => Promise<unknown>, object]>([
    ['the store browser', (name) => deleteFile({ mountPointId: shelf, relativePath: name }), { deleted: true }],
    ['its id', (_name, id) => deleteStoredFile(id), { status: 'deleted' }],
    ['a document tool', (name) => useTool('doc_delete_file', { path: name }), { success: true }],
  ])('says that a file on disk was deleted, by %s', async (_who, remove, deleted) => {
    await failEachRead(fileAlone, remove, async (name, _id, answer) => {
      if (await onDisk(name) === null) expect(answer).toMatchObject(deleted);
      else expect(isRefused(answer)).toBe(true);
    });
  });

  it('says that a delete failed while an upload with the bytes of the file is still there', async () => {
    const samePut = async (name: string) => (await putBoth(name, 'the uploaded map')).id;
    await failEachRead(samePut, (name) => deleteFile({ mountPointId: shelf, relativePath: name }), async (name, id, answer) => {
      if (await linkAt(name)) {
        expect(answer).toHaveProperty('refused');
        await expectUploadAt(name, id);
        expect(await deleteFile({ mountPointId: shelf, relativePath: name })).toMatchObject({ deleted: true });
      } else {
        expect(answer).toMatchObject({ deleted: true });
      }
      expect(await linkAt(name)).toBeNull();
      expect(await onDisk(name)).toBeNull();
    });
  });

  it.each<[string, (from: string, to: string) => Promise<unknown>]>([
    ['the store browser', (from, to) => moveFile({ sourceMountPointId: shelf, sourcePath: from, destMountPointId: shelf, destPath: to })],
    ['a document tool', (from, to) => useTool('doc_move_file', { path: from, new_path: to })],
    ['the folder\'s move', (from, to) => moveFolder({ mountPointId: shelf, fromPath: path.posix.dirname(from), toPath: path.posix.dirname(to) })],
  ])('says that a file on disk was moved, by %s', async (_who, move) => {
    const goal = (name: string) => `moved-${name}`;
    await failEachRead(fileAlone, (name) => move(name, goal(name)), async (name, _id, answer) => {
      const isThere = await onDisk(goal(name)) === 'the old map';
      expect(await onDisk(name)).toBe(isThere ? null : 'the old map');
      expect(isRefused(answer)).toBe(!isThere);
      await letRefreshesEnd();
      // What the index missed, a scan brings up to date.
      await scan();
      expect(await linkAt(isThere ? goal(name) : name)).toMatchObject({ source: 'filesystem' });
      expect(await linkAt(isThere ? name : goal(name))).toBeNull();
    });
  });

  it.each<[string, (name: string, annex: string) => Promise<unknown>, (name: string) => string, string]>([
    ['copied by the store browser', (name) => copyFile({
      sourceMountPointId: shelf, sourcePath: name, destMountPointId: shelf, destPath: `copy-${name}`,
    }), (name) => `copy-${name}`, 'the old map'],
    ['copied by a document tool', (name, annex) => useTool('doc_copy_file', {
      source_mount_point: shelf, source_path: name, dest_mount_point: annex, dest_path: name,
    }), (name) => `../annex/${name}`, 'the old map'],
    ['hard-linked', (name) => linkFile({
      sourceMountPointId: shelf, sourcePath: name, destMountPointId: shelf, destPath: `twin-${name}`,
    }), (name) => `twin-${name}`, 'the old map'],
    ['written over by the store browser', (name) => writeFile({
      mountPointId: shelf, relativePath: name, data: Buffer.from('a better map'), force: true,
    }), (name) => name, 'a better map'],
    ['edited by a document tool', (name) => useTool('doc_str_replace', { path: name, find: 'the old', replace: 'a better' }), (name) => name, 'a better map'],
    ['made by a document tool', (name) => useTool('doc_write_file', { path: `new-${name}`, content: 'a new map' }), (name) => `new-${name}`, 'a new map'],
  ])('says that a file on disk was %s', async (_what, change, resultOf, text) => {
    const shelfFolder = root;
    root = path.join(shelfFolder, 'shelf');
    await fs.mkdir(root);
    await fs.mkdir(path.join(shelfFolder, 'annex'));
    shelf = await makeStore(`Inner shelf ${counter}`, root);
    const annex = await makeStore(`Annex ${counter}`, path.join(shelfFolder, 'annex'));
    try {
      await failEachRead(fileAlone, (name) => change(name, annex), async (name, _id, answer) => {
        expect(isRefused(answer)).toBe(await onDisk(resultOf(name)) !== text);
        await letRefreshesEnd();
      }, { file: 'map.md' });
    } finally {
      root = shelfFolder;
    }
  });

  it('never leaves a file open to characters that a folder\'s move takes out of Disguises, when what it says cannot be read', async () => {
    const closed = async (name: string) => {
      const at = `Disguises/${name}`;
      await fs.mkdir(path.dirname(onShelf(at)), { recursive: true });
      await fs.writeFile(onShelf(at), '---\ncharacter_read: false\n---\nA secret');
      await processMountFile(await storeRow(), onShelf(at), at);
      return (await linkAt(at))!.id;
    };
    const move = (name: string) => moveFolder({ mountPointId: shelf, fromPath: `Disguises/${path.posix.dirname(name)}`, toPath: path.posix.dirname(name) });
    await failEachRead(closed, move, async (name) => {
      expect((await linkAt(name))?.allowCharacterRead ?? false).toBe(false);
      await scan();
      const entry = await linkAt(await onDisk(name) === null ? `Disguises/${name}` : name);
      expect(entry).toMatchObject({ allowCharacterRead: false });
    }, { file: 'secret.md' });
  });

  it('says that an upload was moved', async () => {
    const uploadAlone = async (name: string) => {
      await putUpload(name, 'the uploaded map');
      return (await linkAt(name))!.id;
    };
    const move = (name: string) => moveFile({ sourceMountPointId: shelf, sourcePath: name, destMountPointId: shelf, destPath: `moved-${name}` });
    await failEachRead(uploadAlone, move, async (name, id, answer) => {
      if (await linkAt(name)) {
        expect(answer).toHaveProperty('refused');
        await expectUploadAt(name, id);
      } else {
        expect(answer).toMatchObject({ destPath: `moved-${name}` });
        await expectUploadAt(`moved-${name}`, id);
      }
    });
  });

  describe('in a database-backed store', () => {
    let cellar: string;
    beforeEach(async () => { cellar = await makeStore(`Cellar ${counter}`, '', { mountType: 'database' }); });
    const stored = async (name: string) => {
      await storeMountFile({ mountPointId: cellar, relativePath: name, data: Buffer.from('the cellar map'), originalMimeType: 'application/pdf' });
      return (await linkAt(name, cellar))!.id;
    };

    it('says that a file was deleted', async () => {
      await failEachRead(stored, (name) => deleteFile({ mountPointId: cellar, relativePath: name }), async (name, _id, answer) => {
        if (await linkAt(name, cellar)) expect(isRefused(answer)).toBe(true);
        else expect(answer).toMatchObject({ deleted: true });
      });
    });

    it('says that a file was hard-linked', async () => {
      const link = (name: string) => linkFile({ sourceMountPointId: cellar, sourcePath: name, destMountPointId: cellar, destPath: `twin-${name}` });
      await failEachRead(stored, link, async (name, _id, answer) => {
        expect(isRefused(answer)).toBe((await linkAt(`twin-${name}`, cellar)) === null);
      });
    });

    it('takes a deleted file out of what used it, though the look after the delete fails', async () => {
      const { characters, docMountFileLinks } = getRepositories();
      const id = await stored('portraits/ottoline.pdf');
      const { id: characterId } = await characters.create({ name: 'Ottoline' } as never);
      await characters.update(characterId, { defaultImageId: id });
      const remove = docMountFileLinks.deleteWithGC.bind(docMountFileLinks);
      let hasGone = false;
      jest.spyOn(docMountFileLinks, 'deleteWithGC').mockImplementation(async (...args) => {
        const answer = await remove(...args);
        hasGone = true;
        return answer;
      });
      const reads = docMountFileLinks as unknown as Record<'queryJoined', (...args: unknown[]) => Promise<unknown>>;
      const read = reads.queryJoined.bind(docMountFileLinks);
      jest.spyOn(reads, 'queryJoined').mockImplementation(async (...args) => {
        if (hasGone) {
          hasGone = false;
          throw sqliteError('SQLITE_IOERR');
        }
        return read(...args);
      });

      expect(await deleteStoredFile(id, { dissociate: true })).toMatchObject({ status: 'deleted', dissociated: true });

      expect(await linkAt('portraits/ottoline.pdf', cellar)).toBeNull();
      expect((await characters.findByIdRaw(characterId))?.defaultImageId ?? null).toBeNull();
    });

    it('does not say so when the delete itself failed', async () => {
      const id = await stored('maps/cellar.pdf');
      const links = getRepositories().docMountFileLinks as unknown as Record<'ensureTable', (...args: unknown[]) => Promise<unknown>>;
      const remove = getRepositories().docMountFileLinks.deleteWithGC.bind(links);
      jest.spyOn(getRepositories().docMountFileLinks, 'deleteWithGC').mockImplementationOnce(async (...args) => {
        jest.spyOn(links, 'ensureTable').mockRejectedValueOnce(sqliteError('SQLITE_BUSY'));
        return remove(...args);
      });
      await expect(deleteFile({ mountPointId: cellar, relativePath: 'maps/cellar.pdf' })).rejects.toThrow('locked');
      expect((await linkAt('maps/cellar.pdf', cellar))?.id).toBe(id);
    });
  });
});

describe('a move of a file on disk that has the path of an upload', () => {
  /** The file is at its new name with an entry of its own, and the upload is as it was. */
  const parted = async (from: string, to: string, id: string) => {
    expect(await onDisk(to)).toBe('another map');
    await expectUploadAt(from, id);
    const moved = (await linkAt(to))!;
    expect(moved).toMatchObject({ source: 'filesystem' });
    expect(moved.id).not.toBe(id);
    expect(moved.description ?? '').toBe('');
    expect(await chunksOf(moved.id)).toContain('another map');
    expect((await scan()).errors).toEqual([]);
  };
  const eventually = async (check: () => Promise<void>) => {
    for (let tries = 0; ; tries++) {
      try { return await check(); } catch (error) { if (tries > 100) throw error; }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };

  it('leaves the upload where it is, from the store browser', async () => {
    const { id } = await putBoth('map.pdf');
    await getRepositories().docMountFileLinks.update(id, { description: 'The harbor, 1924' });
    await scan();
    await moveFile({ sourceMountPointId: shelf, sourcePath: 'map.pdf', destMountPointId: shelf, destPath: 'other.pdf' });
    await parted('map.pdf', 'other.pdf', id);
    expect(await linkAt('map.pdf')).toMatchObject({ description: 'The harbor, 1924' });
  });

  it('leaves the upload where it is, from the document tools', async () => {
    const { id } = await putBoth('map.md');
    await scan();
    expect(await useTool('doc_move_file', { path: 'map.md', new_path: 'other.md' })).toMatchObject({ success: true });
    await eventually(async () => expect(await chunksOf((await linkAt('other.md'))!.id)).toContain('another map'));
    await parted('map.md', 'other.md', id);
  });

  it.each(['database', 'filesystem'])('or a copy to a %s store takes nothing of the upload along', async (kind) => {
    const { id } = await putBoth('map.pdf');
    await getRepositories().docMountFileLinks.update(id, { description: 'The harbor, 1924' });
    const otherRoot = path.join(root, 'other');
    await fs.mkdir(otherRoot);
    const cellar = await makeStore(`Cellar ${counter}`, kind === 'database' ? '' : otherRoot);
    const to = { sourceMountPointId: shelf, sourcePath: 'map.pdf', destMountPointId: cellar };

    await copyFile({ ...to, destPath: 'copy.pdf' });
    await moveFile({ ...to, destPath: 'moved.pdf' });

    for (const name of ['copy.pdf', 'moved.pdf']) {
      const link = (await linkAt(name, cellar))!;
      expect(link.description ?? '').toBe('');
      expect(link.id).not.toBe(id);
    }
    expect(await onDisk('map.pdf')).toBeNull();
    await expectUploadAt('map.pdf', id);
  });

  it('still moves the entry of a file with the bytes of the upload', async () => {
    const { id } = await putBoth('map.pdf', 'the uploaded map');
    await moveFile({ sourceMountPointId: shelf, sourcePath: 'map.pdf', destMountPointId: shelf, destPath: 'other.pdf' });
    expect(await linkAt('other.pdf')).toMatchObject({ id, source: 'filesystem' });
    expect(await linkAt('map.pdf')).toBeNull();
  });

  it('or a hard link of it puts the upload in no group', async () => {
    const { id } = await putBoth('map.pdf');
    await linkFile({ sourceMountPointId: shelf, sourcePath: 'map.pdf', destMountPointId: shelf, destPath: 'same.pdf' });
    expect(await linkAt('map.pdf')).toMatchObject({ id, linkGroupId: null });
    expect(await linkAt('same.pdf')).toMatchObject({ source: 'filesystem', linkGroupId: null });
  });
});

describe('an upload stored just before the chunks of a file are written', () => {
  /** The person deletes the file and uploads theirs. */
  const uploadInstead = async () => {
    await fs.unlink(onShelf('map.pdf'));
    await putUpload('map.pdf', 'the uploaded map');
  };

  it.each(['a file already indexed', 'a new file'])('keeps its bytes and gets none of the text: %s', async (which) => {
    if (which === 'a file already indexed') {
      await fs.writeFile(onShelf('map.pdf'), 'the old map');
      await scan();
    }
    await fs.writeFile(onShelf('map.pdf'), 'another map');
    const { docMountChunks } = getRepositories();
    const replace = docMountChunks.replaceForLink.bind(docMountChunks);
    jest.spyOn(docMountChunks, 'replaceForLink').mockImplementationOnce(async (...args) => {
      await uploadInstead();
      return replace(...args);
    });

    expect(await processMountFile(await storeRow(), onShelf('map.pdf'), 'map.pdf')).toEqual({ status: 'beside-upload' });

    const { id } = (await linkAt('map.pdf'))!;
    await expectUploadAt('map.pdf', id);
    expect(await chunksOf(id)).not.toContain('another map');
  });

  it('is not taken out again when the chunks of a new file cannot be written', async () => {
    await fs.writeFile(onShelf('map.pdf'), 'another map');
    jest.spyOn(getRepositories().docMountChunks, 'replaceForLink').mockImplementationOnce(async () => {
      await uploadInstead();
      throw sqliteError('SQLITE_FULL');
    });

    await expect(processMountFile(await storeRow(), onShelf('map.pdf'), 'map.pdf')).rejects.toThrow('full');

    await expectUploadAt('map.pdf', (await linkAt('map.pdf'))!.id);
  });
});

describe('an upload stored between the look at an entry and its delete', () => {
  /** What the database keeps for an entry of a file on disk, closed as a Markdown file that was renamed. */
  const closedEntry = (relativePath: string, bytes: string) => getRepositories().docMountFileLinks.linkFilesystemFile({
    mountPointId: shelf, relativePath, fileName: path.basename(relativePath), fileType: 'txt',
    sha256: sha256OfString(bytes), fileSizeBytes: bytes.length, lastModified: new Date().toISOString(),
    conversionStatus: 'skipped', plainTextLength: null, chunkCount: 0,
    allowEmbed: false, allowCharacterRead: false, allowCharacterWrite: false,
  });
  /** Stores the upload when the entry is about to go, after everything that was asked first. */
  const uploadBeforeDelete = (store: () => Promise<unknown>) => {
    const { docMountFileLinks } = getRepositories();
    const remove = docMountFileLinks.deleteWithGC.bind(docMountFileLinks);
    return jest.spyOn(docMountFileLinks, 'deleteWithGC').mockImplementationOnce(async (...args) => {
      await store();
      return remove(...args);
    });
  };
  /** The write of an upload that had asked the store's guard before. */
  const linkUpload = (relativePath: string) => getRepositories().docMountFileLinks.linkBlobContent({
    mountPointId: shelf, relativePath, fileName: path.basename(relativePath), folderId: null, fileType: 'blob',
    originalFileName: path.basename(relativePath), originalMimeType: 'application/pdf', storedMimeType: 'application/pdf',
    sha256: sha256OfString('the uploaded map'), data: Buffer.from('the uploaded map'),
  } as never);

  it('is kept when a file its store leaves out no longer asks to be closed', async () => {
    await getRepositories().docMountPoints.update(shelf, { excludePatterns: ['notes.txt'] });
    await closedEntry('notes.txt', 'the old notes');
    await fs.writeFile(onShelf('notes.txt'), 'open notes');
    const read = fs.readFile.bind(fs) as (...args: unknown[]) => Promise<unknown>;
    let isStored = false;
    jest.spyOn(fs, 'readFile').mockImplementation((async (...args: unknown[]) => {
      const bytes = await read(...args);
      if (!isStored && args[0] === onShelf('notes.txt')) {
        isStored = true;
        await fs.unlink(onShelf('notes.txt'));
        await putUpload('notes.txt', 'the uploaded map');
      }
      return bytes;
    }) as never);

    expect(await processMountFile(await storeRow(), onShelf('notes.txt'), 'notes.txt')).toEqual({ status: 'beside-upload' });

    expect(isStored).toBe(true);
    await expectUploadAt('notes.txt', (await linkAt('notes.txt'))!.id);
  });

  it('and such an entry still goes when no upload came', async () => {
    await getRepositories().docMountPoints.update(shelf, { excludePatterns: ['notes.txt'] });
    await closedEntry('notes.txt', 'the old notes');
    await fs.writeFile(onShelf('notes.txt'), 'open notes');
    expect(await processMountFile(await storeRow(), onShelf('notes.txt'), 'notes.txt')).toEqual({ status: 'unsupported' });
    expect(await linkAt('notes.txt')).toBeNull();
  });

  it('is kept when the closure of a path no file was put at is taken back', async () => {
    await closedEntry('notes.txt', 'the closed notes');
    const remove = uploadBeforeDelete(() => putUpload('notes.txt', 'the uploaded map'));
    await changeFolderStoreIndexOnHost({
      kind: 'arrival-undone', file: { mountPointId: shelf, relativePath: 'notes.txt' }, sha256: sha256OfString('the closed notes'), flagsBefore: null,
    });
    expect(remove).toHaveBeenCalledTimes(1);
    await expectUploadAt('notes.txt', (await linkAt('notes.txt'))!.id);
  });

  it('is kept when an entry filed under a symbolic link gives way to the file\'s own', async () => {
    await fs.mkdir(onShelf('maps'));
    await fs.writeFile(onShelf('maps/map.pdf'), 'the old map');
    await scan();
    await fs.symlink(onShelf('maps'), onShelf('charts'));
    await closedEntry('charts/map.pdf', 'the old map');
    const remove = uploadBeforeDelete(() => linkUpload('charts/map.pdf'));

    await changeFolderStoreIndexOnHost({ kind: 'file-written', file: { mountPointId: shelf, relativePath: 'charts/map.pdf' } });

    expect(remove).toHaveBeenCalledTimes(1);
    await expectUploadAt('charts/map.pdf', (await linkAt('charts/map.pdf'))!.id);
    expect(await linkAt('maps/map.pdf')).toMatchObject({ source: 'filesystem' });
  });

  it('is kept when it takes the path a file has just been moved to', async () => {
    await fs.writeFile(onShelf('map.pdf'), 'the old map');
    await scan();
    const { id } = (await linkAt('map.pdf'))!;
    await fs.rename(onShelf('map.pdf'), onShelf('other.pdf'));
    // The folder watcher was first.
    await processMountFile(await storeRow(), onShelf('other.pdf'), 'other.pdf');
    const remove = uploadBeforeDelete(async () => {
      await fs.unlink(onShelf('other.pdf'));
      await putUpload('other.pdf', 'the uploaded map');
    });

    await changeFolderStoreIndexOnHost({
      kind: 'file-moved', linkId: id, from: { mountPointId: shelf, relativePath: 'map.pdf' }, to: { mountPointId: shelf, relativePath: 'other.pdf' },
    });

    expect(remove).toHaveBeenCalledTimes(1);
    const upload = (await linkAt('other.pdf'))!;
    expect(upload.id).not.toBe(id);
    await expectUploadAt('other.pdf', upload.id);
    // As when the watcher has not come by: the next scan drops the old entry.
    expect(await linkAt('map.pdf')).toMatchObject({ id });
    expect(await scan()).toMatchObject({ filesDeleted: 1, errors: [] });
  });

  it('is kept, and counted, when its store is converted and the file has gone', async () => {
    await fs.writeFile(onShelf('map.pdf'), 'the old map');
    await scan();
    await fs.unlink(onShelf('map.pdf'));
    const remove = uploadBeforeDelete(() => linkUpload('map.pdf'));

    const { convertResult: result } = await convertStoreToDatabase(shelf);

    expect(remove).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ filesMigrated: 1, filesAlreadyInDatabase: 1, filesSkipped: 0 });
    await expectUploadAt('map.pdf', (await linkAt('map.pdf'))!.id);
  });
});

describe('a folder or a store that holds a file and an upload with one path', () => {
  it('is copied with the file, which is not named as left behind', async () => {
    await putBoth('maps/map.pdf');
    await fs.writeFile(onShelf('maps/sketch.xyz'), 'a sketch');

    const copied = await copyFolder({ mountPointId: shelf, fromPath: 'maps', toPath: 'copy' });

    expect(copied).toMatchObject({ files: 1, leftOut: ['maps/sketch.xyz'] });
    expect(await onDisk('copy/map.pdf')).toBe('another map');
    expect(await linkAt('copy/map.pdf')).toMatchObject({ source: 'filesystem' });
  });

  it('is converted with the upload, and the file that stays in the folder is named', async () => {
    const { id } = await putBoth('map.md');
    await putBoth('same.md', 'the uploaded map');
    await putUpload('alone.md', 'the uploaded map');

    const { convertResult } = await convertStoreToDatabase(shelf);

    expect(convertResult).toMatchObject({ filesMigrated: 3, filesAlreadyInDatabase: 3, leftBesideUploads: ['map.md'], errors: [] });
    await expectUploadAt('map.md', id);
    expect(await onDisk('map.md')).toBe('another map');
  });
});

describe('a write by Quilltap itself at the path of an upload', () => {
  /** The document core indexes behind its answer. */
  const eventually = async (check: () => Promise<void>) => {
    for (let tries = 0; ; tries++) {
      try { return await check(); } catch (error) { if (tries > 100) throw error; }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };

  it('replaces the upload when it was asked to', async () => {
    await putUpload('map.pdf', 'the uploaded map');
    const { id } = (await linkAt('map.pdf'))!;
    await storeMountFile({ mountPointId: shelf, relativePath: 'map.pdf', data: Buffer.from('a better map'), collisionStrategy: 'overwrite' });
    expect(await linkAt('map.pdf')).toMatchObject({ id, source: 'filesystem' });
    expect(await chunksOf(id)).toContain('a better map');
    expect((await scan()).errors).toEqual([]);
  });

  it('leaves alone an upload that arrives while a new file is put there', async () => {
    mockWaits.lookedAtFolder = () => putUpload('map.pdf', 'the uploaded map');
    await storeMountFile({ mountPointId: shelf, relativePath: 'map.pdf', data: Buffer.from('another map') });
    const { id } = (await linkAt('map.pdf'))!;
    expect(await heldBytes(id)).toBe('the uploaded map');
    expect((await scan()).errors).toEqual([expect.stringContaining('map.pdf')]);
  });

  it('gives the entry to the file a document tool makes of the upload it edited', async () => {
    await putUpload('map.md', 'the uploaded map');
    const { id } = (await linkAt('map.md'))!;
    expect(await useTool('doc_str_replace', { path: 'map.md', find: 'uploaded', replace: 'mended' })).toMatchObject({ success: true });
    await eventually(async () => {
      expect(await linkAt('map.md')).toMatchObject({ id, source: 'filesystem' });
      expect(await chunksOf(id)).toContain('the mended map');
    });
    expect((await scan()).errors).toEqual([]);
  });

  it('keeps the upload when a document tool edits the file beside it', async () => {
    await putUpload('map.md', 'the uploaded map');
    const { id } = (await linkAt('map.md'))!;
    await fs.writeFile(onShelf('map.md'), 'another map');
    expect(await useTool('doc_str_replace', { path: 'map.md', find: 'another', replace: 'a different' })).toMatchObject({ success: true });
    expect(await fs.readFile(onShelf('map.md'), 'utf-8')).toBe('a different map');
    // The refresh behind the answer comes to the same as this pass.
    expect(await processMountFile(await storeRow(), onShelf('map.md'), 'map.md')).toEqual({ status: 'beside-upload' });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await linkAt('map.md')).toMatchObject({ id, source: 'database' });
    expect(await heldBytes(id)).toBe('the uploaded map');
  });

  describe('of a file that a deconversion wrote out while the database kept it', () => {
    let cellar: string;
    let folder: string;
    const inCellar = (name: string, input: object) => useTool(name, { mount_point: cellar, ...input });
    const read = async (relativePath: string) => (await inCellar('doc_read_file', { path: relativePath }));

    beforeEach(async () => {
      cellar = await makeStore(`Cellar ${counter}`, '', { includePatterns: ['*.md'] });
      await getRepositories().docMountFileLinks.linkBlobContent({
        mountPointId: cellar, relativePath: 'notes.txt', fileName: 'notes.txt', folderId: null,
        originalFileName: 'notes.txt', originalMimeType: 'text/plain', storedMimeType: 'text/plain',
        sha256: sha256OfString('the first notes'), data: Buffer.from('the first notes'),
      });
      folder = path.join(root, 'cellar');
      await deconvertStoreToFilesystem(cellar, folder);
      expect(await linkAt('notes.txt', cellar)).toMatchObject({ source: 'database' });
      expect(await inCellar('doc_write_file', { path: 'notes.txt', content: 'the second notes' })).toMatchObject({ success: true });
      expect(await fs.readFile(path.join(folder, 'notes.txt'), 'utf-8')).toBe('the second notes');
    });

    it('makes one file of the two, so a delete leaves no older version', async () => {
      await letRefreshesEnd();
      const deleted = await inCellar('doc_delete_file', { path: 'notes.txt' });
      expect(deleted).toMatchObject({ success: true });
      expect(deleted.formattedText).not.toContain('still there');
      expect(await read('notes.txt')).toMatchObject({ success: false });
      expect(await linkAt('notes.txt', cellar)).toBeNull();
    });

    it('and so does a forced write of the store browser, a PDF too', async () => {
      await writeFile({ mountPointId: cellar, relativePath: 'notes.txt', data: Buffer.from('the third notes'), force: true });
      await getRepositories().docMountFileLinks.linkBlobContent({
        mountPointId: cellar, relativePath: 'map.pdf', fileName: 'map.pdf', folderId: null, fileType: 'pdf',
        originalFileName: 'map.pdf', originalMimeType: 'application/pdf', storedMimeType: 'application/pdf',
        sha256: sha256OfString('the uploaded map'), data: Buffer.from('the uploaded map'),
      });
      await writeFile({ mountPointId: cellar, relativePath: 'map.pdf', data: Buffer.from('a better map'), force: true });
      for (const name of ['notes.txt', 'map.pdf']) {
        expect(await linkAt(name, cellar)).toMatchObject({ source: 'filesystem', chunkCount: 0 });
        await deleteStoreFileAtPath(cellar, name);
        expect(await linkAt(name, cellar)).toBeNull();
      }
    });

    it('and a rename leaves none at the old name', async () => {
      await letRefreshesEnd();
      expect(await inCellar('doc_move_file', { path: 'notes.txt', new_path: 'diary.txt' })).toMatchObject({ success: true });
      expect(await read('notes.txt')).toMatchObject({ success: false });
      expect(await linkAt('notes.txt', cellar)).toBeNull();
      expect((await read('diary.txt')).formattedText).toContain('the second notes');
    });
  });
});

describe('a forced write at a path that a file on disk and an upload both have', () => {
  /** What the store browser does: it read the file on disk, and says when that was changed last. */
  const overwrite = async (relativePath: string) => storeMountFile({
    mountPointId: shelf, relativePath, data: Buffer.from('a better map'), force: true, collisionStrategy: 'overwrite',
    expectedMtime: (await fs.stat(onShelf(relativePath))).mtime.getTime(),
  });

  it.each([['map.md', 'markdown'], ['map.pdf', 'pdf'], ['map.webp', 'blob']])('replaces the file and leaves the upload: %s', async (name, fileType) => {
    const { id } = await putBoth(name);
    await scan();

    const stored = await overwrite(name);

    expect(await onDisk(name)).toBe('a better map');
    await expectUploadAt(name, id);
    // The entry at the path is the upload's, and says nothing of the file.
    expect(stored).toMatchObject({ kind: 'filesystem', fileType, sizeBytes: 'a better map'.length });
    expect(stored.linkId).toBeUndefined();
    expect(stored.fileId).toBeUndefined();
    expect((await scan()).errors).toEqual([expect.stringContaining(name)]);
    await expectUploadAt(name, id);
  });

  it.each(['map.md', 'map.pdf', 'map.webp'])('and so does the write of the command line: %s', async (name) => {
    const { id } = await putBoth(name);
    await writeFile({ mountPointId: shelf, relativePath: name, data: Buffer.from('a better map'), force: true });
    expect(await onDisk(name)).toBe('a better map');
    await expectUploadAt(name, id);
  });

  it.each<[string, string]>([['at its own path', 'maps/map.pdf'], ['through a linked folder', 'charts/map.pdf']])(
    'leaves alone an upload that takes the path of the file while the new one is indexed, %s', async (_how, writtenTo) => {
      await fs.mkdir(onShelf('maps'));
      await fs.symlink(onShelf('maps'), onShelf('charts'));
      await fs.writeFile(onShelf('maps/map.pdf'), 'the old map');
      await scan();
      expect(await linkAt('maps/map.pdf')).toMatchObject({ source: 'filesystem' });
      // The person deletes the file and uploads theirs.
      mockWaits.read = async () => {
        await fs.unlink(onShelf('maps/map.pdf'));
        await putUpload('maps/map.pdf', 'the uploaded map');
      };

      expect((await overwrite(writtenTo)).linkId).toBeUndefined();

      await expectUploadAt('maps/map.pdf', (await linkAt('maps/map.pdf'))!.id);
      expect((await scan()).errors).toEqual([]);
    });

  it('takes the entry of an upload with nothing on disk, by another spelling too', async () => {
    await putUpload('Café.webp', 'the uploaded map');
    const { id } = (await linkAt('Café.webp'))!;
    await writeFile({ mountPointId: shelf, relativePath: 'CAFÉ.webp', data: Buffer.from('a better map'), force: true });
    // Where the disk keeps the two names apart, both files can be read, and the upload stays.
    const oneFile = (await onDisk('Café.webp')) !== null;
    if (oneFile) expect(await linkAt('CAFÉ.webp')).toMatchObject({ id, source: 'filesystem' });
    else await expectUploadAt('Café.webp', id);
  });

  it('and so does a copy', async () => {
    const { id } = await putBoth('map.pdf');
    await fs.writeFile(onShelf('better.pdf'), 'a better map');
    await copyFile({ sourceMountPointId: shelf, sourcePath: 'better.pdf', destMountPointId: shelf, destPath: 'map.pdf', force: true });
    expect(await onDisk('map.pdf')).toBe('a better map');
    await expectUploadAt('map.pdf', id);
  });

  it('also when the path runs through a linked folder', async () => {
    const { id } = await putBoth('maps/map.pdf');
    await fs.symlink(onShelf('maps'), onShelf('charts'));
    await overwrite('charts/map.pdf');
    expect(await onDisk('maps/map.pdf')).toBe('a better map');
    await expectUploadAt('maps/map.pdf', id);
  });

  it('also when the disk takes the names of the two for one', async () => {
    await putUpload('Café.webp', 'the uploaded map');
    const { id } = (await linkAt('Café.webp'))!;
    await fs.writeFile(onShelf('CAFÉ.webp'), 'another map');
    await overwrite('CAFÉ.webp');
    expect(await onDisk('CAFÉ.webp')).toBe('a better map');
    await expectUploadAt('Café.webp', id);
  });

  it('takes the entry when the file had the bytes of the upload, which the path then showed', async () => {
    const { id } = await putBoth('map.webp', 'the uploaded map');
    expect(await overwrite('map.webp')).toMatchObject({ linkId: id });
    expect(await linkAt('map.webp')).toMatchObject({ id, source: 'filesystem' });
  });

  it('writes nothing when it cannot be told whether an upload is there', async () => {
    const { id } = await putBoth('map.pdf');
    const expectedMtime = (await fs.stat(onShelf('map.pdf'))).mtime.getTime();
    const write = () => storeMountFile({
      mountPointId: shelf, relativePath: 'map.pdf', data: Buffer.from('a better map'), force: true, collisionStrategy: 'overwrite', expectedMtime,
    });
    const { error } = await whileReadsFail(getRawMountIndexDatabase()!, (sql) => sql.includes('doc_mount_file_links'), write);
    expect(error).toMatchObject({ code: 'READ_FAILED' });
    expect(await onDisk('map.pdf')).toBe('another map');
    await expectUploadAt('map.pdf', id);
  });
});

describe('a file that the job child has written, indexed by the parent', () => {
  it.each([
    ['over an upload', { overUpload: true }, 'filesystem', 'another map'],
    ['with no word of an upload', {}, 'database', null],
  ])('%s', async (_what, said, source, indexed) => {
    await putUpload('map.pdf', 'the uploaded map');
    const { id } = (await linkAt('map.pdf'))!;
    await fs.writeFile(onShelf('map.pdf'), 'another map');

    await changeFolderStoreIndexOnHost({ kind: 'file-written', file: { mountPointId: shelf, relativePath: 'map.pdf' }, ...said });

    expect(await linkAt('map.pdf')).toMatchObject({ id, source });
    expect(await heldBytes(id)).toBe(source === 'database' ? 'the uploaded map' : null);
    expect(await chunksOf(id)).toBe(indexed ?? '');
  });
});

describe('a hard link of a file in a store that was converted', () => {
  it('keeps its entry for its own file when the converted one is edited', async () => {
    const otherRoot = path.join(root, 'other');
    await fs.mkdir(otherRoot);
    await fs.writeFile(onShelf('plan.md'), 'the first plan');
    const cellar = await makeStore(`Cellar ${counter}`, otherRoot);
    await getRepositories().docMountPoints.update(shelf, { excludePatterns: ['other'] });
    await scan();
    await linkFile({ sourceMountPointId: shelf, sourcePath: 'plan.md', destMountPointId: cellar, destPath: 'same-plan.md' });
    const { id } = (await linkAt('plan.md'))!;

    await convertStoreToDatabase(cellar);
    expect(await linkAt('plan.md')).toMatchObject({ id, source: 'filesystem' });
    await writeDatabaseDocument(cellar, 'same-plan.md', 'the second plan');

    const { docMountFileLinks } = getRepositories();
    expect(await docMountFileLinks.findByIdWithContent(id)).toMatchObject({
      source: 'filesystem', sha256: (await linkAt('plan.md'))!.sha256,
    });
    expect(await scan()).toMatchObject({ filesModified: 0, filesDeleted: 0, errors: [] });
    expect(await chunksOf(id)).toContain('the first plan');
  });

  it('takes its kept uploads out of their groups when a store is moved to a folder', async () => {
    const cellar = await makeStore(`Cellar ${counter}`, '', { includePatterns: ['*.md'] });
    const attic = await makeStore(`Attic ${counter}`, '');
    await storeMountFile({
      mountPointId: cellar, relativePath: 'harbor.webp', data: Buffer.from('the harbor'), originalMimeType: 'image/webp', transcodeImages: false,
    });
    await linkFile({ sourceMountPointId: cellar, sourcePath: 'harbor.webp', destMountPointId: attic, destPath: 'harbor.webp' });
    const { id } = (await linkAt('harbor.webp', cellar))!;

    await deconvertStoreToFilesystem(cellar, path.join(root, 'cellar'));

    expect(await linkAt('harbor.webp', cellar)).toMatchObject({ id, source: 'database', linkGroupId: null });
    expect(await heldBytes(id)).toBe('the harbor');
    expect(await linkAt('harbor.webp', attic)).toMatchObject({ linkGroupId: null });
    await getRepositories().docMountPoints.update(cellar, { enabled: false });
  });
});
