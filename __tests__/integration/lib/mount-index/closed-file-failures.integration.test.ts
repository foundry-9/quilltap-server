/**
 * A file closed to characters stays closed when something goes wrong around it:
 * Quilltap restarts, a write to the index fails, or a file or folder cannot be
 * read. See `hard-link-closure.integration.test.ts` for the rule itself.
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

// Started and not waited for by a save, and it would outlive the suite.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));

jest.mock('@/lib/files/cloud-placeholder', () => {
  const real = jest.requireActual('@/lib/files/cloud-placeholder');
  return { ...real, isEvictedCloudPlaceholder: jest.fn(real.isEvictedCloudPlaceholder) };
});

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { isEvictedCloudPlaceholder } from '@/lib/files/cloud-placeholder';
import { scanMountPoint } from '@/lib/mount-index/scanner';
import { markdownNameOnDisk } from '@/lib/mount-index/names-on-disk';
import { copyFile, deleteFile, moveFile } from '@/lib/mount-index/file-ops';
import { convertStoreToDatabase } from '@/lib/mount-index/store-admin';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';
import { createCache } from '@/lib/utils/cache';

let instance: RealInstance;
let store: string;
let root: string;
const made: Array<{ id: string; root: string }> = [];

const OPEN = { read: true, write: true, embed: true };
const CLOSED = { read: false, write: false, embed: false };
const text = (flags: string, body = 'The harbormaster lied.') => `---\n${flags}\n---\n# Keeper\n\n${body}`;
const closing = text('character_read: false');
const calm = text('mood: calm');

const links = () => getRepositories().docMountFileLinks;
const scan = async (id = store) => scanMountPoint((await getRepositories().docMountPoints.findById(id))!);
const at = (relativePath: string) => path.join(root, relativePath);
const flagsAt = async (relativePath: string, id = store) => {
  const link = await links().findByMountPointAndPath(id, relativePath);
  return link && { read: link.allowCharacterRead, write: link.allowCharacterWrite, embed: link.allowEmbed };
};
const put = async (relativePath: string, content: string | Buffer) => {
  await fs.mkdir(path.dirname(at(relativePath)), { recursive: true });
  await fs.writeFile(at(relativePath), content);
};
const isThere = (absolutePath: string) => fs.lstat(absolutePath).then(() => true, () => false);
/** Long enough for the disk's times to tell what came before. */
const twoSecondsLater = () => new Promise((done) => setTimeout(done, 2_200));

async function openStore(mountType: 'database' | 'filesystem', patterns: { includePatterns?: string[]; excludePatterns?: string[] } = {}) {
  const folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'closed-file-failures-')));
  const { id } = await getRepositories().docMountPoints.create({
    name: `Chart Room ${made.length + 1}`, basePath: mountType === 'database' ? '' : folder, mountType, storeType: 'documents',
    includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0, ...patterns,
  } as never);
  made.push({ id, root: folder });
  return { id, root: folder };
}

const useTool = async (name: string, input: object, operator = false) => await executeDocEditTool(
  name as never,
  { mount_point: store, ...input } as never,
  (operator ? { userId: 'user-1', operatorOverride: true } : {
    userId: 'user-1', characterId: 'char-odalys',
    mountPool: {
      characterMountPointId: null, participantMountPointIds: [], groupMountPointIds: [],
      projectMountPointIds: made.map((one) => one.id), globalMountPointId: null,
    },
  }) as never,
) as { success: boolean; error?: string };
const read = (relativePath: string, id = store) => useTool('doc_read_file', { mount_point: id, path: relativePath });
const REFUSED = { success: false, error: expect.stringContaining('File not found') };

const seen = () => createCache<{ file: { dev: bigint; ino: bigint }; at: number }>('mount-index.closed-in-place');
/** What is in memory goes, as when Quilltap stops. */
const restart = () => {
  seen().clear();
  createCache('mount-index.closed-entries-gone').clear();
};

beforeAll(async () => {
  instance = await startRealInstance('closed-file-failures');
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

afterEach(async () => {
  jest.restoreAllMocks();
  jest.mocked(isEvictedCloudPlaceholder).mockReset()
    .mockImplementation(jest.requireActual('@/lib/files/cloud-placeholder').isEvictedCloudPlaceholder);
  restart();
  for (const { id, root: folder } of made.splice(0)) {
    for (const link of await links().findByMountPointId(id)) await links().deleteWithGC(link.id);
    await getRepositories().docMountPoints.delete(id);
    await fs.rm(folder, { recursive: true, force: true });
  }
});

describe('a closed file whose folder is renamed while Quilltap is stopped', () => {
  const closedAfterwards = async (relativePath: string, id = store) => {
    expect(await read(relativePath, id)).toMatchObject(REFUSED);
    await scan(id);
    expect(await flagsAt(relativePath, id)).toEqual(CLOSED);
  };

  it('stays closed, though the rename changed no date of the file', async () => {
    ({ id: store, root } = await openStore('filesystem'));
    await put('Old/notes.md', closing);
    await put('Disguises/Masks/letter.txt', closing);
    await scan();
    await fs.rename(at('Old/notes.md'), at('Old/notes.txt'));
    await twoSecondsLater();
    await scan();
    expect([await flagsAt('Old/notes.txt'), await flagsAt('Disguises/Masks/letter.txt')]).toEqual([CLOSED, CLOSED]);
    restart();
    await fs.rename(at('Old'), at('New'));
    await fs.rename(at('Disguises/Masks'), at('Masks'));
    await closedAfterwards('New/notes.txt');
    await closedAfterwards('Masks/letter.txt');
  });

  it('stays closed in the store it was moved to, when the store it left is scanned first', async () => {
    ({ id: store, root } = await openStore('filesystem'));
    const annex = await openStore('filesystem');
    await put('Disguises/Masks/letter.txt', closing);
    await twoSecondsLater();
    await scan();
    restart();
    await fs.rename(at('Disguises/Masks'), path.join(annex.root, 'Masks'));
    await scan();
    await closedAfterwards('Masks/letter.txt', annex.id);
  });

  it('stays closed when its drive has another number since it was plugged in again', async () => {
    ({ id: store, root } = await openStore('filesystem'));
    await put('Disguises/Masks/letter.txt', closing);
    await twoSecondsLater();
    await scan();
    const entry = (await links().findByMountPointAndPath(store, 'Disguises/Masks/letter.txt'))!;
    const known = seen().peek(entry.id)!;
    seen().set(entry.id, { at: known.at, file: { ...known.file, dev: known.file.dev + BigInt(1) } });
    await fs.rename(at('Disguises/Masks'), at('Masks'));
    await closedAfterwards('Masks/letter.txt');
  });

  it('is not taken for a copy that was there all along, once a scan has seen it in its place', async () => {
    ({ id: store, root } = await openStore('filesystem'));
    const annex = await openStore('filesystem');
    await put('plan.md', closing);
    await fs.writeFile(path.join(annex.root, 'copy.txt'), closing);
    await twoSecondsLater();
    await scan();
    restart();
    await scan(); // finds it unchanged
    await fs.rm(at('plan.md'));
    await scan();
    await scan(annex.id);
    expect(await flagsAt('copy.txt', annex.id)).toEqual(OPEN);
  });
});

describe('a closed file under a new name, when the index cannot be written', () => {
  /** Let `passes` entries be made, and refuse the ones after them. */
  const refuseEntriesAfter = (passes: number) => {
    const real = links().linkFilesystemFile.bind(links());
    let calls = 0;
    return jest.spyOn(links(), 'linkFilesystemFile').mockImplementation(async (input) => {
      calls += 1;
      if (calls > passes) throw new Error('database is locked');
      return real(input);
    });
  };
  const ways: Array<[string, (dest: string) => Promise<unknown>]> = [
    ['copied in the Library', (dest) => copyFile({ sourceMountPointId: store, sourcePath: 'notes.md', destMountPointId: dest, destPath: 'notes.txt' })],
    ['moved in the Library', (dest) => moveFile({ sourceMountPointId: store, sourcePath: 'notes.md', destMountPointId: dest, destPath: 'notes.txt' })],
    ['copied with doc_copy_file', async (dest) => {
      const { success, error } = await useTool('doc_copy_file', {
        source_mount_point: store, source_path: 'notes.md', dest_mount_point: dest, dest_path: 'notes.txt',
      }, true);
      if (!success) throw new Error(error);
    }],
    ['imported', (dest) => storeMountFile({
      mountPointId: dest, relativePath: 'notes.txt', data: Buffer.from(closing), collisionStrategy: 'error-if-exists',
      closedAs: { embed: false, characterRead: false, characterWrite: false },
    })],
  ];

  it.each(ways)('is not put there when it is %s and its closed entry cannot be made', async (_how, put_) => {
    ({ id: store, root } = await openStore('filesystem'));
    const annex = await openStore('filesystem');
    await put('notes.md', closing);
    await scan();
    refuseEntriesAfter(0);
    await expect(put_(annex.id)).rejects.toThrow();
    expect(await isThere(path.join(annex.root, 'notes.txt'))).toBe(false);
    expect(await isThere(at('notes.md'))).toBe(true);
    expect(await flagsAt('notes.md')).toEqual(CLOSED);
  });

  it.each(ways)('is closed when it is %s and only its indexing fails', async (_how, put_) => {
    ({ id: store, root } = await openStore('filesystem'));
    const annex = await openStore('filesystem');
    await put('notes.md', closing);
    await scan();
    refuseEntriesAfter(1);
    await put_(annex.id);
    expect(await flagsAt('notes.txt', annex.id)).toEqual(CLOSED);
    expect(await read('notes.txt', annex.id)).toMatchObject(REFUSED);
    jest.restoreAllMocks();
    restart();
    await scan(annex.id);
    expect(await flagsAt('notes.txt', annex.id)).toEqual(CLOSED);
    expect((await links().findByMountPointAndPath(annex.id, 'notes.txt'))!.chunkCount).toBeGreaterThan(0);
  });

  it('is not renamed with doc_move_file when its closed entry cannot be made, and is closed when only its indexing fails', async () => {
    ({ id: store, root } = await openStore('filesystem', { excludePatterns: ['Private'] }));
    await put('Private/notes.md', closing);
    const rename = () => useTool('doc_move_file', { path: 'Private/notes.md', new_path: 'notes.txt' }, true);
    refuseEntriesAfter(0);
    expect(await rename()).toMatchObject({ success: false });
    expect([await isThere(at('Private/notes.md')), await isThere(at('notes.txt'))]).toEqual([true, false]);
    jest.restoreAllMocks();
    refuseEntriesAfter(1);
    expect(await rename()).toMatchObject({ success: true });
    expect(await flagsAt('notes.txt')).toEqual(CLOSED);
  });

  it('leaves no trace of a copy that was not made, on a free path or a held one', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    ({ id: store, root } = await openStore('filesystem'));
    await put('notes.md', closing);
    await put('Shelf/held.txt', calm);
    await scan();
    await fs.chmod(at('Shelf'), 0o500);
    const copy = (destPath: string, force = false) =>
      copyFile({ sourceMountPointId: store, sourcePath: 'notes.md', destMountPointId: store, destPath, force });
    try {
      await expect(copy('Shelf/new.txt')).rejects.toThrow();
      await expect(copy('Shelf/held.txt', true)).rejects.toThrow();
    } finally {
      await fs.chmod(at('Shelf'), 0o700);
    }
    expect([await flagsAt('Shelf/new.txt'), await flagsAt('Shelf/held.txt')]).toEqual([null, OPEN]);
    expect(await fs.readFile(at('Shelf/held.txt'), 'utf-8')).toBe(calm);
  });

  // The entry that closes the new name is made first. Each way of putting the file
  // there takes it back when the file did not arrive.
  const intoShelf: Array<[string, (dest: string, destPath: string) => Promise<unknown>]> = [
    ['moved in the Library', (dest, destPath) => moveFile({ sourceMountPointId: store, sourcePath: 'notes.md', destMountPointId: dest, destPath })],
    ['imported', (dest, destPath) => storeMountFile({
      mountPointId: dest, relativePath: destPath, data: Buffer.from(closing), collisionStrategy: 'error-if-exists',
      closedAs: { embed: false, characterRead: false, characterWrite: false },
    })],
    ['copied with doc_copy_file', async (dest, destPath) => {
      const { success, error } = await useTool('doc_copy_file', {
        source_mount_point: store, source_path: 'notes.md', dest_mount_point: dest, dest_path: destPath,
      }, true);
      if (!success) throw new Error(error);
    }],
  ];

  it.each(intoShelf)('leaves no closed entry behind when it is %s and the file cannot be put there', async (_how, put_) => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    ({ id: store, root } = await openStore('filesystem'));
    const annex = await openStore('filesystem');
    await put('notes.md', closing);
    await scan();
    const shelf = path.join(annex.root, 'Shelf');
    await fs.mkdir(shelf);
    await fs.chmod(shelf, 0o500);
    const made_ = jest.spyOn(links(), 'linkFilesystemFile');
    try {
      await expect(put_(annex.id, 'Shelf/new.txt')).rejects.toThrow();
    } finally {
      await fs.chmod(shelf, 0o700);
    }
    // The entry was made, so it is the taking back that is seen here.
    expect(made_.mock.calls.map(([input]) => input.relativePath)).toEqual(['Shelf/new.txt']);
    expect(await isThere(path.join(shelf, 'new.txt'))).toBe(false);
    expect(await flagsAt('Shelf/new.txt', annex.id)).toBeNull();
    expect([await isThere(at('notes.md')), await flagsAt('notes.md')]).toEqual([true, CLOSED]);
  });

  it('leaves no closed entry behind when it is renamed with doc_move_file and the file cannot be put there', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    ({ id: store, root } = await openStore('filesystem'));
    await put('notes.md', closing);
    await put('Shelf/held.txt', calm);
    await scan();
    await fs.chmod(at('Shelf'), 0o500);
    const made_ = jest.spyOn(links(), 'linkFilesystemFile');
    try {
      expect(await useTool('doc_move_file', { path: 'notes.md', new_path: 'Shelf/new.txt' }, true)).toMatchObject({ success: false });
    } finally {
      await fs.chmod(at('Shelf'), 0o700);
    }
    expect(made_.mock.calls.map(([input]) => input.relativePath)).toEqual(['Shelf/new.txt']);
    expect(await flagsAt('Shelf/new.txt')).toBeNull();
    expect([await isThere(at('notes.md')), await flagsAt('notes.md')]).toEqual([true, CLOSED]);
  });

  it('gives a held path its flags back when an import that may not replace it finds it taken', async () => {
    ({ id: store, root } = await openStore('filesystem'));
    await put('Shelf/held.txt', calm);
    await scan();
    await expect(storeMountFile({
      mountPointId: store, relativePath: 'Shelf/held.txt', data: Buffer.from(closing), collisionStrategy: 'error-if-exists',
      closedAs: { embed: false, characterRead: false, characterWrite: false },
    })).rejects.toThrow();
    expect(await flagsAt('Shelf/held.txt')).toEqual(OPEN);
    expect(await fs.readFile(at('Shelf/held.txt'), 'utf-8')).toBe(calm);
  });

  it('stays closed where a copy failed half-way and left a file at the new name', async () => {
    ({ id: store, root } = await openStore('filesystem'));
    await put('notes.md', closing);
    await scan();
    const realCopy = fs.copyFile.bind(fs);
    jest.spyOn(fs, 'copyFile').mockImplementation(async (from, to, mode) => {
      if (!String(to).endsWith('half.txt')) return realCopy(from, to, mode);
      await fs.writeFile(to as string, closing.slice(0, 40));
      throw Object.assign(new Error('EIO: i/o error, copyfile'), { code: 'EIO' });
    });
    await expect(copyFile({ sourceMountPointId: store, sourcePath: 'notes.md', destMountPointId: store, destPath: 'half.txt' }))
      .rejects.toThrow('EIO');
    // Part of the closed text is on disk under a name that says nothing: the entry is all that closes it.
    expect(await isThere(at('half.txt'))).toBe(true);
    expect(await flagsAt('half.txt')).toEqual(CLOSED);
    expect(await read('half.txt')).toMatchObject(REFUSED);
  });

  it('keeps its Markdown name when another name of it cannot be closed', async () => {
    if (process.platform === 'win32') return;
    ({ id: store, root } = await openStore('filesystem'));
    const annex = await openStore('filesystem');
    await put('notes.md', closing);
    await scan();
    await fs.link(at('notes.md'), at('notes.txt'));
    refuseEntriesAfter(0);
    const paths = { sourceMountPointId: store, sourcePath: 'notes.md', destMountPointId: annex.id, destPath: 'notes.md' };
    await expect(deleteFile({ mountPointId: store, relativePath: 'notes.md' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(moveFile(paths)).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(storeMountFile({
      mountPointId: store, relativePath: 'notes.md', data: Buffer.from(calm), collisionStrategy: 'error-if-exists', force: true,
    })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await fs.readFile(at('notes.md'), 'utf-8')).toBe(closing);
    expect(await read('notes.txt')).toMatchObject(REFUSED);
    jest.restoreAllMocks();
    await deleteFile({ mountPointId: store, relativePath: 'notes.md' });
    restart();
    await scan();
    expect(await flagsAt('notes.txt')).toEqual(CLOSED);
  });
});

describe('the entry of a closed file that was renamed', () => {
  const evict = (isIt: () => boolean) => {
    const real = jest.requireActual('@/lib/files/cloud-placeholder').isEvictedCloudPlaceholder;
    jest.mocked(isEvictedCloudPlaceholder).mockImplementation((stat) => (stat.size === Buffer.byteLength(closing) ? isIt() : real(stat)));
  };
  /** The entry stays through the scan, an hour passes, and a later scan can read everything. */
  const staysUntilKnown = async (target: string, whenReadable: () => unknown) => {
    const { errors } = await scan();
    expect(errors.join()).toContain('sealed.md');
    expect(await flagsAt('sealed.md')).toEqual(CLOSED);
    restart();
    await whenReadable();
    await scan();
    expect([await flagsAt('sealed.md'), await flagsAt(target)]).toEqual([null, CLOSED]);
  };

  it.each([
    ['indexes', {}],
    ['leaves out', { includePatterns: ['*.md'] }],
  ])('stays while the file is only in the cloud, under a name its store %s', async (_what, patterns) => {
    ({ id: store, root } = await openStore('filesystem', patterns));
    await put('sealed.md', closing);
    await scan();
    await fs.rename(at('sealed.md'), at('sealed.txt'));
    evict(() => true);
    await staysUntilKnown('sealed.txt', () => evict(() => false));
  });

  it('stays when the file came back from the cloud after the scan had passed it', async () => {
    ({ id: store, root } = await openStore('filesystem'));
    await put('sealed.md', closing);
    await scan();
    await fs.rename(at('sealed.md'), at('sealed.txt'));
    let looks = 0;
    evict(() => (looks += 1) === 1);
    await staysUntilKnown('sealed.txt', () => undefined);
  });

  it('stays while a folder that may hold the file cannot be listed', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    ({ id: store, root } = await openStore('filesystem'));
    await put('sealed.md', closing);
    await put('Locked/other.txt', calm);
    await scan();
    await fs.rename(at('sealed.md'), at('Locked/sealed.txt'));
    await fs.chmod(at('Locked'), 0o000);
    try {
      await staysUntilKnown('Locked/sealed.txt', () => fs.chmod(at('Locked'), 0o700));
    } finally {
      await fs.chmod(at('Locked'), 0o700);
    }
  });

  it('stays while the names of a file of its size cannot be told', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    ({ id: store, root } = await openStore('filesystem'));
    const { root: outside } = await openStore('filesystem');
    await getRepositories().docMountPoints.delete(made[1].id); // a folder that is no store
    await put('sealed.md', closing);
    await scan();
    await fs.rm(at('sealed.md'));
    await put('other.txt', closing.replace('lied', 'died')); // as long, and of another text
    await fs.link(at('other.txt'), path.join(outside, 'other.txt'));
    await put('Locked/plain.txt', 'Nothing here.');
    await fs.chmod(at('Locked'), 0o000);
    createCache('mount-index.names-on-disk').clear();
    try {
      expect(await markdownNameOnDisk(at('other.txt'), [root])).toBe('unknown');
    } finally {
      await fs.chmod(at('Locked'), 0o700);
    }
    // Good for a minute, though the folder can be listed again.
    const { errors } = await scan();
    expect(errors.join()).toContain('other.txt');
    expect(await flagsAt('sealed.md')).toEqual(CLOSED);
  });
});

describe('an entry a scan could not index', () => {
  const failOnce = () => {
    const real = jest.requireActual('@/lib/files/cloud-placeholder').isEvictedCloudPlaceholder;
    jest.mocked(isEvictedCloudPlaceholder).mockImplementationOnce(() => { throw new Error('EIO: the disk did not answer'); })
      .mockImplementation(real);
  };
  const entryAt = async (relativePath: string) => {
    const link = await links().findByMountPointAndPath(store, relativePath);
    return link && { status: link.conversionStatus, error: link.conversionError ?? null, hasChunks: (link.chunkCount ?? 0) > 0 };
  };

  it('is chunked once its store indexes the path, when it was kept only to close the file (#1161)', async () => {
    ({ id: store, root } = await openStore('filesystem', { includePatterns: ['*.md'] }));
    await put('sealed.md', closing);
    await scan();
    await fs.rename(at('sealed.md'), at('sealed.txt'));
    await scan();
    expect(await entryAt('sealed.txt')).toEqual({ status: 'skipped', error: null, hasChunks: false });

    // The store indexes the path now, and the scan that would chunk the file cannot read it.
    await getRepositories().docMountPoints.update(store, { includePatterns: ['*.md', '*.txt'] });
    failOnce();
    expect((await scan()).errors.join()).toContain('sealed.txt');
    expect(await entryAt('sealed.txt')).toMatchObject({ status: 'failed', hasChunks: false });

    expect(await scan()).toMatchObject({ filesModified: 1, errors: [] });
    expect(await entryAt('sealed.txt')).toEqual({ status: 'converted', error: null, hasChunks: true });
    expect(await flagsAt('sealed.txt')).toEqual(CLOSED);
    // And it is settled: the next scan has nothing to do.
    expect(await scan()).toMatchObject({ filesModified: 0, errors: [] });
  });

  it('loses the mark at the next scan that can read its file, though the bytes are the same', async () => {
    ({ id: store, root } = await openStore('filesystem'));
    await put('log.md', calm);
    await scan();
    failOnce();
    await scan();
    expect(await entryAt('log.md')).toMatchObject({ status: 'failed', hasChunks: true });

    expect((await scan()).errors).toEqual([]);
    expect(await entryAt('log.md')).toEqual({ status: 'converted', error: null, hasChunks: true });
    expect(await flagsAt('log.md')).toEqual(OPEN);
  });
});

describe('a text file under Disguises/ whose own text closes it', () => {
  it.each([
    ['filesystem', 'filesystem'], ['filesystem', 'database'], ['database', 'filesystem'], ['database', 'database'],
  ] as const)('stays closed when it is copied or moved from a %s store into a %s one', async (from, into) => {
    ({ id: store, root } = await openStore('filesystem'));
    const annex = await openStore(into);
    for (const name of ['copied', 'moved']) await put(`Disguises/${name}.txt`, text('character_read: false', name));
    await put('Disguises/calm.txt', calm);
    await scan();
    if (from === 'database') await convertStoreToDatabase(store);
    const to = (name: string) => ({ sourceMountPointId: store, sourcePath: `Disguises/${name}.txt`, destMountPointId: annex.id, destPath: `${name}.txt` });
    await copyFile(to('copied'));
    await moveFile(to('moved'));
    await copyFile(to('calm'));
    expect(await Promise.all(['copied.txt', 'moved.txt', 'calm.txt'].map((name) => flagsAt(name, annex.id)))).toEqual([CLOSED, CLOSED, OPEN]);
  });
});

describe('a file closed in the write that stores it in the database', () => {
  it('is closed by a conversion when it was linked to a Markdown name since the last scan, as a document or as bytes', async () => {
    if (process.platform === 'win32') return;
    ({ id: store, root } = await openStore('filesystem'));
    await put('notes.txt', closing);
    await put('bytes.txt', Buffer.concat([Buffer.from(closing), Buffer.from([0xff])]));
    await scan();
    for (const name of ['notes', 'bytes']) await fs.link(at(`${name}.txt`), at(`${name}.md`));
    expect([await flagsAt('notes.txt'), await flagsAt('bytes.txt')]).toEqual([OPEN, OPEN]);
    await convertStoreToDatabase(store);
    expect([await flagsAt('notes.txt'), await flagsAt('bytes.txt')]).toEqual([CLOSED, CLOSED]);
  });

  it('is never there open, as a new upload or over an open one', async () => {
    ({ id: store, root } = await openStore('database'));
    // Whatever would close it afterwards fails.
    jest.spyOn(links(), 'updatePolicyFlags').mockRejectedValue(new Error('database is locked'));
    const upload = (relativePath: string, content: string, closedAs?: { embed: boolean; characterRead: boolean; characterWrite: boolean }) => storeMountFile({
      mountPointId: store, relativePath, data: Buffer.from(content), collisionStrategy: 'overwrite', enqueueEmbedding: false, closedAs,
    });
    const closed = { embed: false, characterRead: false, characterWrite: false };
    await upload('new.bak', closing, closed);
    await upload('held.bak', calm);
    expect(await flagsAt('held.bak')).toEqual(OPEN);
    await upload('held.bak', closing, closed);
    await upload('ledger.bak', closing, { ...closed, characterRead: true, embed: true });
    expect([await flagsAt('new.bak'), await flagsAt('held.bak'), await flagsAt('ledger.bak')])
      .toEqual([CLOSED, CLOSED, { read: true, write: false, embed: true }]);
  });
});

describe('what a move of a closed file asks', () => {
  it('does not go through the entries of every store for a file with other names', async () => {
    if (process.platform === 'win32') return;
    ({ id: store, root } = await openStore('filesystem'));
    const annex = await openStore('filesystem');
    const { root: outside } = await openStore('filesystem');
    await getRepositories().docMountPoints.delete(made[2].id); // a backup tool's folder
    await put('one.md', closing);
    await put('two.txt', closing);
    for (const name of ['one.md', 'two.txt']) await fs.link(at(name), path.join(outside, name));
    await scan();
    const everyEntry = jest.spyOn(links(), 'findByMountPointId');
    await moveFile({ sourceMountPointId: store, sourcePath: 'one.md', destMountPointId: annex.id, destPath: 'one.md' });
    await moveFile({ sourceMountPointId: annex.id, sourcePath: 'one.md', destMountPointId: annex.id, destPath: 'one.txt' });
    await moveFile({ sourceMountPointId: store, sourcePath: 'two.txt', destMountPointId: annex.id, destPath: 'two.txt' });
    expect(everyEntry).not.toHaveBeenCalled();
    expect([await flagsAt('one.txt', annex.id), await flagsAt('two.txt', annex.id)]).toEqual([CLOSED, OPEN]);
  });
});
