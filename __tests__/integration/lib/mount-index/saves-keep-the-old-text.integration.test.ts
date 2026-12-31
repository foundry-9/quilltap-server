/**
 * What a save into a folder store leaves on disk and in the index (refactor 5.1,
 * S8.P12, L162). The writer itself, `disk-write.ts`, has its own suite; this one
 * goes through the doors that use it, on a real instance and real folders.
 *
 *  - a save that fails partway leaves the old text, whichever door it came by;
 *  - a file is replaced by a rename, and its index entry stays the one it had,
 *    also for the folder watcher and a scan;
 *  - a file with several names is written in place, and every name's entry follows;
 *  - the copy a cut-off save leaves is no document, and characters do not see it.
 */

// Started and not waited for by a save, and it would outlive the suite.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { afterSync, fillDiskAt } from '../../../helpers/failing-writes';
import { until } from '../../helpers/background-work';
import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { scanMountPoint } from '@/lib/mount-index/scanner';
import { copyFile, linkFile, moveFile, writeFile, writeFsFileBytes } from '@/lib/mount-index/file-ops';
import { deleteFolder, moveFolder } from '@/lib/mount-index/folder-ops';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { deconvertStoreToFilesystem } from '@/lib/mount-index/store-admin';
import { attachMountPoint, detachMountPoint } from '@/lib/mount-index/watcher';
import { onDocumentDeleted } from '@/lib/mount-index/db-store-events';
import { writeFileWithMtimeCheck } from '@/lib/doc-edit/path-resolver';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';

const OLD = '# Harbour\n\nThe old text of the chapter, which nobody has a copy of.';
const NEW = '# Harbour\n\nThe new text of the chapter, a good deal longer than the old one was, so that half of it covers most of that.';
const CLOSING = '---\ncharacter_read: false\n---\n# Keeper\n\nThe harbormaster lied.';

const posix = process.platform === 'win32' ? it.skip : it;

let instance: RealInstance;
let store: string;
let root: string;
const made: Array<{ id: string; root: string }> = [];

const links = () => getRepositories().docMountFileLinks;
const mount = async (id = store) => (await getRepositories().docMountPoints.findById(id))!;
const scan = async () => scanMountPoint(await mount());
const at = (relativePath: string) => path.join(root, relativePath);
const read = (relativePath: string) => fs.readFile(at(relativePath), 'utf-8');
const entryAt = async (relativePath: string, id = store) => (await links().findByMountPointAndPath(id, relativePath))!;
const chunksOf = async (relativePath: string) =>
  (await getRepositories().docMountChunks.findByLinkId((await entryAt(relativePath)).id)).map((chunk) => chunk.content).join('\n');
const onDiskAt = (relativePath: string) => ({
  absolutePath: at(relativePath), scope: 'document_store' as const, relativePath, mountPointId: store, mountType: 'filesystem' as const,
});

async function openStore(mountType: 'database' | 'filesystem' = 'filesystem') {
  const folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'saves-keep-')));
  const { id } = await getRepositories().docMountPoints.create({
    name: `Harbour Shelf ${randomUUID().slice(0, 8)}`, basePath: mountType === 'database' ? '' : folder, mountType, storeType: 'documents',
    includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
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
      projectMountPointIds: [store], globalMountPointId: null,
    },
  }) as never,
) as { success: boolean; error?: string; result?: { files?: Array<{ path: string }>; matches?: Array<{ path: string }> } };

beforeAll(async () => {
  instance = await startRealInstance('saves-keep-the-old-text');
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

beforeEach(async () => {
  ({ id: store, root } = await openStore());
  await fs.writeFile(at('notes.md'), OLD);
  await scan();
});

afterEach(async () => {
  jest.restoreAllMocks();
  for (const { id, root: folder } of made.splice(0)) {
    await detachMountPoint(id);
    for (const link of await links().findByMountPointId(id)) await links().deleteWithGC(link.id);
    await getRepositories().docMountPoints.delete(id);
    await fs.rm(folder, { recursive: true, force: true });
  }
});

describe('L162: a save that fails partway leaves the old text and its entry', () => {
  it.each<[string, () => Promise<unknown>]>([
    ['the document writer', () => writeFileWithMtimeCheck(onDiskAt('notes.md'), NEW)],
    ['the byte writer', async () => writeFsFileBytes(await mount(), 'notes.md', Buffer.from(NEW))],
    ['an upload over it', () => storeMountFile({ mountPointId: store, relativePath: 'notes.md', data: Buffer.from(NEW), collisionStrategy: 'overwrite' })],
    ['a forced write', () => writeFile({ mountPointId: store, relativePath: 'notes.md', data: Buffer.from(NEW), force: true })],
  ])('by %s', async (_door, save) => {
    const before = await entryAt('notes.md');
    await fillDiskAt(NEW);
    await expect(save()).rejects.toMatchObject({ code: 'ENOSPC' });
    expect(await read('notes.md')).toBe(OLD);
    expect(await fs.readdir(root)).toEqual(['notes.md']);
    jest.restoreAllMocks();
    await scan();
    expect(await entryAt('notes.md')).toMatchObject({ id: before.id, sha256: before.sha256 });
  });

  it('by a character\'s doc_write_file', async () => {
    await fillDiskAt(NEW);
    expect(await useTool('doc_write_file', { path: 'notes.md', content: NEW })).toMatchObject({ success: false });
    expect(await read('notes.md')).toBe(OLD);
  });

  posix('of a hard-linked file, by the document writer and by the byte writer', async () => {
    await linkFile({ sourceMountPointId: store, sourcePath: 'notes.md', destMountPointId: store, destPath: 'twin.md' });
    await fillDiskAt(NEW);
    await expect(writeFileWithMtimeCheck(onDiskAt('notes.md'), NEW)).rejects.toMatchObject({ code: 'ENOSPC' });
    await expect(writeFsFileBytes(await mount(), 'twin.md', Buffer.from(NEW))).rejects.toMatchObject({ code: 'ENOSPC' });
    await expect(writeFsFileBytes(await mount(), 'twin.md', Buffer.from(NEW), { replace: true })).rejects.toMatchObject({ code: 'ENOSPC' });
    expect([await read('notes.md'), await read('twin.md')]).toEqual([OLD, OLD]);
  });
});

describe('a file that another program saves during a save', () => {
  it.each([['one name', false], ['two names', true]])('is not written over, with %s', async (_names, linked) => {
    if (linked && process.platform === 'win32') return;
    if (linked) await fs.link(at('notes.md'), at('twin.md'));
    const expected = (await fs.stat(at('notes.md'))).mtime.getTime();
    // After the first look at the file's time, and while the new text or the safety copy is made.
    const theirs = async () => {
      await fs.writeFile(at('notes.md'), 'Theirs.');
      await fs.utimes(at('notes.md'), new Date(), new Date(expected + 60_000));
    };
    const probe = await fs.open(at('notes.md'), 'r');
    const handles = Object.getPrototypeOf(probe);
    await probe.close();
    const realWrite = handles.writeFile;
    if (linked) await afterSync(async () => (await fs.readdir(root)).some((name) => name.endsWith('.qtkeep')), theirs);
    else {
      jest.spyOn(handles, 'writeFile').mockImplementation(async function (this: unknown, ...args: unknown[]) {
        await realWrite.apply(this, args);
        if (String(args[0]) === NEW) await theirs();
      });
    }
    await expect(writeFileWithMtimeCheck(onDiskAt('notes.md'), NEW, expected)).rejects.toThrow('mtime mismatch');
    expect(await read('notes.md')).toBe('Theirs.');
    expect((await fs.readdir(root)).filter((name) => name.startsWith('.'))).toEqual([]);
  });
});

it('an upload that expects a version is not written over one saved while it was being written', async () => {
  const expectedMtime = (await fs.stat(at('notes.md'))).mtime.getTime();
  const realRead = fs.readFile.bind(fs);
  // The new file is read back before it takes the name: the moment between the look and the change.
  jest.spyOn(fs, 'readFile').mockImplementation((async (...args: Parameters<typeof fs.readFile>) => {
    const found = await realRead(...args);
    if (String(args[0]).endsWith('.qtwrite')) {
      await fs.writeFile(at('notes.md'), 'Theirs.');
      await fs.utimes(at('notes.md'), new Date(), new Date(expectedMtime + 60_000));
    }
    return found;
  }) as never);
  await expect(storeMountFile({ mountPointId: store, relativePath: 'notes.md', data: Buffer.from(NEW), collisionStrategy: 'overwrite', expectedMtime }))
    .rejects.toMatchObject({ code: 'CONFLICT' });
  expect(await read('notes.md')).toBe('Theirs.');
});

describe('the index after a save', () => {
  it('has the entry it had, with its id, its caption and its new chunks, and says so after a scan', async () => {
    await links().update((await entryAt('notes.md')).id, { description: 'The first draft' } as never);
    const before = await entryAt('notes.md');
    const { mtime } = await writeFileWithMtimeCheck(onDiskAt('notes.md'), NEW);
    expect(mtime).toBe((await fs.stat(at('notes.md'))).mtime.getTime());
    expect(await useTool('doc_write_file', { path: 'notes.md', content: `${NEW} More.` }, true)).toMatchObject({ success: true });
    await until(async () => (await chunksOf('notes.md')).includes('More.'));
    for (const _when of ['at once', 'after a scan']) {
      expect(await entryAt('notes.md')).toMatchObject({ id: before.id, description: 'The first draft' });
      expect((await entryAt('notes.md')).sha256).not.toBe(before.sha256);
      expect(await chunksOf('notes.md')).toContain('More.');
      expect(await scan()).toMatchObject({ filesDeleted: 0, filesNew: 0, errors: [] });
    }
  });

  it('is brought in step by the folder watcher without the entry ever going', async () => {
    const before = await entryAt('notes.md');
    const deleted = jest.fn();
    const stopListening = onDocumentDeleted(deleted);
    const dropped = jest.spyOn(links(), 'deleteWithGC');
    await attachMountPoint(store);
    // Straight to the disk, so that only the watcher can tell the index.
    await writeFileWithMtimeCheck(onDiskAt('notes.md'), NEW);
    await until(async () => (await entryAt('notes.md')).sha256 !== before.sha256);
    expect(await entryAt('notes.md')).toMatchObject({ id: before.id });
    expect(await chunksOf('notes.md')).toContain('The new text');
    await detachMountPoint(store);
    expect(dropped).not.toHaveBeenCalled();
    expect(deleted).not.toHaveBeenCalled();
    if (typeof stopListening === 'function') (stopListening as () => void)();
  });

  posix('follows under every name of a file that is written over, one another program linked included', async () => {
    await linkFile({ sourceMountPointId: store, sourcePath: 'notes.md', destMountPointId: store, destPath: 'twin.md' });
    await fs.link(at('notes.md'), at('theirs.md'));
    await scan();
    const ids = await Promise.all(['notes.md', 'twin.md', 'theirs.md'].map(async (name) => (await entryAt(name)).id));
    await writeFile({ mountPointId: store, relativePath: 'notes.md', data: Buffer.from(NEW), force: true });
    expect((await fs.stat(at('notes.md'))).nlink).toBe(3);
    for (const [index, name] of ['notes.md', 'twin.md', 'theirs.md'].entries()) {
      expect(await read(name)).toBe(NEW);
      expect((await entryAt(name)).id).toBe(ids[index]);
      expect(await chunksOf(name)).toContain('The new text');
    }
    expect((await entryAt('twin.md')).linkGroupId).toBe((await entryAt('notes.md')).linkGroupId);
  });

  posix('follows under the other name of a picture that a conversion left an entry', async () => {
    const drawer = await openStore('database');
    const picture = Buffer.from('a picture, as far as the store knows');
    await storeMountFile({ mountPointId: drawer.id, relativePath: 'map.webp', data: picture, transcodeImages: false });
    await deconvertStoreToFilesystem(drawer.id, drawer.root);
    await linkFile({ sourceMountPointId: drawer.id, sourcePath: 'map.webp', destMountPointId: drawer.id, destPath: 'twin.webp' });
    const twin = await links().findByMountPointAndPath(drawer.id, 'twin.webp')
      ?? await links().addLinkAt((await entryAt('map.webp', drawer.id)).id, { mountPointId: drawer.id, relativePath: 'twin.webp', fileName: 'twin.webp', folderId: null });
    expect(twin).toBeTruthy();
    await writeFile({ mountPointId: drawer.id, relativePath: 'map.webp', data: Buffer.from('another picture'), force: true });
    expect(await fs.readFile(path.join(drawer.root, 'twin.webp'), 'utf-8')).toBe('another picture');
    expect((await entryAt('twin.webp', drawer.id)).sha256).toBe((await entryAt('map.webp', drawer.id)).sha256);
  });
});

(process.platform === 'win32' ? describe.skip : describe)('the text of a closed file copied over a hard link', () => {
  const closedAt = async (relativePath: string) => {
    const entry = await links().findByMountPointAndPath(store, relativePath);
    return entry && !entry.allowCharacterRead && !entry.allowEmbed;
  };

  // A folder that can be listed and not entered: the name is seen, the file is not.
  it('is refused when another name that is not Markdown cannot be looked at', async () => {
    if (process.getuid?.() === 0) return;
    await fs.writeFile(at('sealed.md'), CLOSING);
    await fs.writeFile(at('open.txt'), 'Nobody lied.');
    await fs.mkdir(at('Listed'));
    await fs.link(at('open.txt'), at('Listed/other.txt'));
    await scan();
    await fs.chmod(at('Listed'), 0o444);
    try {
      await expect(copyFile({ sourceMountPointId: store, sourcePath: 'sealed.md', destMountPointId: store, destPath: 'open.txt', force: true }))
        .rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('could not look at "Listed/other.txt"') });
    } finally {
      await fs.chmod(at('Listed'), 0o700);
    }
    expect(await read('Listed/other.txt')).toBe('Nobody lied.');
  });

  it('is refused when the other names cannot all be looked for', async () => {
    if (process.getuid?.() === 0) return;
    await fs.writeFile(at('sealed.md'), CLOSING);
    await fs.writeFile(at('open.txt'), 'Nobody lied.');
    await fs.mkdir(at('Locked'));
    await fs.link(at('open.txt'), at('Locked/other.txt'));
    await scan();
    await fs.chmod(at('Locked'), 0);
    try {
      await expect(copyFile({ sourceMountPointId: store, sourcePath: 'sealed.md', destMountPointId: store, destPath: 'open.txt', force: true }))
        .rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('could not look at "Locked"') });
    } finally {
      await fs.chmod(at('Locked'), 0o700);
    }
    expect(await read('Locked/other.txt')).toBe('Nobody lied.');
    expect(await closedAt('open.txt')).toBe(false);
  });

  it('closes the other names too', async () => {
    await fs.writeFile(at('sealed.md'), CLOSING);
    await fs.writeFile(at('open.txt'), 'Nobody lied.');
    await fs.link(at('open.txt'), at('other.txt'));
    await scan();
    await copyFile({ sourceMountPointId: store, sourcePath: 'sealed.md', destMountPointId: store, destPath: 'open.txt', force: true });
    expect(await read('other.txt')).toBe(CLOSING);
    for (const _when of ['at once', 'after a scan']) {
      expect([await closedAt('open.txt'), await closedAt('other.txt')]).toEqual([true, true]);
      expect(await useTool('doc_read_file', { path: 'other.txt' })).toMatchObject({ success: false });
      await scan();
    }
  });

  it('keeps the other name closed when the first was given to another file, which has the old text', async () => {
    await fs.writeFile(at('sealed.md'), CLOSING);
    await fs.writeFile(at('open.txt'), 'Nobody lied.');
    await fs.link(at('open.txt'), at('other.txt'));
    await scan();
    await afterSync(async () => (await read('other.txt')) === CLOSING, async () => {
      await fs.writeFile(at('theirs.tmp'), 'Nobody lied.');
      await fs.rename(at('theirs.tmp'), at('open.txt'));
    });
    await expect(copyFile({ sourceMountPointId: store, sourcePath: 'sealed.md', destMountPointId: store, destPath: 'open.txt', force: true }))
      .rejects.toMatchObject({ name: 'ReplacedMeanwhileError' });
    expect(await read('other.txt')).toBe(CLOSING);
    expect(await closedAt('other.txt')).toBe(true);
  });

  it('leaves them as open as they were when the copy fails', async () => {
    await fs.writeFile(at('sealed.md'), CLOSING);
    await fs.writeFile(at('open.txt'), 'Nobody lied.');
    await fs.link(at('open.txt'), at('other.txt'));
    await scan();
    await fillDiskAt(CLOSING);
    await expect(copyFile({ sourceMountPointId: store, sourcePath: 'sealed.md', destMountPointId: store, destPath: 'open.txt', force: true }))
      .rejects.toMatchObject({ code: 'ENOSPC' });
    expect(await read('other.txt')).toBe('Nobody lied.');
    expect([await closedAt('open.txt'), await closedAt('other.txt')]).toEqual([false, false]);
  });
});

(process.platform === 'win32' ? describe.skip : describe)('a file that is also in a store that takes no writes', () => {
  let other: { id: string; root: string };
  const ways: Array<[string, () => Promise<unknown>]> = [
    ['a forced write', () => writeFile({ mountPointId: store, relativePath: 'notes.md', data: Buffer.from(NEW), force: true })],
    ['an upload over it', () => storeMountFile({ mountPointId: store, relativePath: 'notes.md', data: Buffer.from(NEW), collisionStrategy: 'overwrite' })],
    ['a forced copy', async () => {
      await fs.writeFile(at('new.md'), NEW);
      return copyFile({ sourceMountPointId: store, sourcePath: 'new.md', destMountPointId: store, destPath: 'notes.md', force: true });
    }],
  ];

  beforeEach(async () => {
    other = await openStore();
    await fs.link(at('notes.md'), path.join(other.root, 'same.md'));
    await scanMountPoint(await mount(other.id));
  });

  it.each(ways.flatMap(([way, act]) => ([
    [way, 'switched off', { enabled: false }, act], [way, 'being converted', { conversionStatus: 'converting' }, act],
  ] as const)))('is not changed by %s when that store is %s', async (_way, _state, state, act) => {
    const before = await entryAt('same.md', other.id);
    const own = await entryAt('notes.md');
    const { name } = await mount(other.id);
    await getRepositories().docMountPoints.update(other.id, state as never);
    await expect(act()).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining(name) });
    expect(await read('notes.md')).toBe(OLD);
    expect(await entryAt('same.md', other.id)).toEqual(before);
    expect(await entryAt('notes.md')).toEqual(own);
    await getRepositories().docMountPoints.update(other.id, { enabled: true, conversionStatus: 'idle' });
    await act();
    expect(await fs.readFile(path.join(other.root, 'same.md'), 'utf-8')).toBe(NEW);
  });
});

(process.platform === 'win32' || process.getuid?.() === 0 ? describe.skip : describe)('a forced write of a hard-linked file while a folder cannot be looked at', () => {
  const force = () => writeFile({ mountPointId: store, relativePath: 'notes.md', data: Buffer.from(NEW), force: true });
  const refusal = async () => {
    const error = await force().catch((err: Error) => err) as Error;
    expect(error).toMatchObject({ name: 'ReachesElsewhereError', code: 'CONFLICT' });
    expect(error.message).not.toContain(root);
    expect(error.message).not.toContain('Try again');
    expect(await read('notes.md')).toBe(OLD);
    return error.message;
  };

  /** A store whose folder is in one that can be closed, so that it is there and cannot be reached. */
  const storeBehind = async () => {
    const { id, root: folder } = await openStore();
    await fs.mkdir(path.join(folder, 'Inner'));
    await getRepositories().docMountPoints.update(id, { basePath: path.join(folder, 'Inner'), enabled: false });
    return { id, folder, name: (await mount(id)).name };
  };

  it('is refused by the name of a store whose folder cannot be reached and may hold a name', async () => {
    const behind = await storeBehind();
    await fs.link(at('notes.md'), path.join(behind.folder, 'Inner/same.md'));
    await fs.chmod(behind.folder, 0);
    try {
      expect(await refusal()).toContain(behind.name);
    } finally {
      await fs.chmod(behind.folder, 0o700);
    }
    expect(await fs.readFile(path.join(behind.folder, 'Inner/same.md'), 'utf-8')).toBe(OLD);
  });

  it('goes ahead when every name was found, wherever else could not be looked', async () => {
    const behind = await storeBehind();
    await fs.link(at('notes.md'), at('twin.md'));
    await fs.mkdir(at('Locked'));
    await fs.chmod(behind.folder, 0);
    await fs.chmod(at('Locked'), 0);
    try {
      await force();
    } finally {
      await fs.chmod(behind.folder, 0o700);
      await fs.chmod(at('Locked'), 0o700);
    }
    expect([await read('notes.md'), await read('twin.md')]).toEqual([NEW, NEW]);
  });

  it('names the folder of the store that could not be looked at', async () => {
    await fs.mkdir(at('Letters/Locked'), { recursive: true });
    await fs.link(at('notes.md'), at('Letters/Locked/other.md'));
    await fs.chmod(at('Letters/Locked'), 0);
    try {
      const message = await refusal();
      expect(message).toContain('"Letters/Locked"');
      expect(message).toContain((await mount()).name);
    } finally {
      await fs.chmod(at('Letters/Locked'), 0o700);
    }
  });

  it('skips a store whose folder is not there', async () => {
    const gone = await openStore();
    await fs.rm(gone.root, { recursive: true });
    await fs.link(at('notes.md'), path.join(os.tmpdir(), `${path.basename(root)}-backup.md`));
    try {
      await force();
      expect(await read('notes.md')).toBe(NEW);
    } finally {
      await fs.rm(path.join(os.tmpdir(), `${path.basename(root)}-backup.md`), { force: true });
    }
  });
});

it('a read-only file with a hard link refuses a forced write in words, and names no folder of the disk', async () => {
  if (process.platform === 'win32' || process.getuid?.() === 0) return;
  await fs.link(at('notes.md'), at('twin.md'));
  await fs.chmod(at('notes.md'), 0o444);
  const error = await writeFile({ mountPointId: store, relativePath: 'notes.md', data: Buffer.from(NEW), force: true }).catch((err: Error) => err);
  expect(error).toMatchObject({ name: 'FileOpError', code: 'UNSUPPORTED' });
  expect((error as Error).message).not.toContain(root);
  expect(await read('twin.md')).toBe(OLD);
});

describe('the safety copy that a save cut off by a crash leaves', () => {
  const kept = `.secret.txt.${randomUUID()}.qtkeep`;
  const warnings = () => jest.mocked(logger.child).mock.results
    .flatMap(({ value }) => (value as { warn: jest.Mock }).warn.mock.calls) as Array<[string, Record<string, unknown>]>;

  beforeEach(async () => {
    await fs.mkdir(at('Letters'));
    await fs.writeFile(at('Letters/secret.txt'), 'half a te');
    await fs.writeFile(at(`Letters/${kept}`), CLOSING);
  });

  it('is named by the scan, gets no entry, and is still there afterwards', async () => {
    for (let pass = 0; pass < 2; pass++) expect(await scan()).toMatchObject({ errors: [] });
    expect(warnings()).toContainEqual([expect.stringContaining('earlier text'), expect.objectContaining({ mountPointId: store, copies: [`Letters/${kept}`] })]);
    expect((await links().findByMountPointId(store)).map((link) => link.relativePath).sort()).toEqual(['Letters/secret.txt', 'notes.md']);
    expect(await read(`Letters/${kept}`)).toBe(CLOSING);
  });

  it('holds back the removal of its folder', async () => {
    await scan();
    await expect(deleteFolder({ mountPointId: store, relativePath: 'Letters', recursive: true })).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining(kept) });
    // The folder is empty in every listing, so the refusal says what is in it.
    await fs.unlink(at('Letters/secret.txt'));
    await scan();
    await expect(deleteFolder({ mountPointId: store, relativePath: 'Letters' })).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining(kept) });
    const elsewhere = await openStore();
    await expect(moveFolder({ mountPointId: store, fromPath: 'Letters', toPath: 'Letters', destMountPointId: elsewhere.id }))
      .rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining(kept) });
    expect(await read(`Letters/${kept}`)).toBe(CLOSING);
    expect(await useTool('doc_delete_folder', { path: 'Letters' })).toMatchObject({ success: false, error: expect.not.stringContaining(kept) });
  });

  it('is closed to characters', async () => {
    const found = async () => [
      ...(await useTool('doc_list_files', {})).result!.files!, ...(await useTool('doc_grep', { query: 'lied' })).result!.matches!,
    ].map((file) => file.path);
    expect(await found()).not.toContain(`Letters/${kept}`);
    expect(await useTool('doc_read_file', { path: `Letters/${kept}` })).toMatchObject({ success: false });
    expect(await useTool('doc_move_file', { path: `Letters/${kept}`, new_path: 'mine.txt' })).toMatchObject({ success: false });
    expect(await useTool('doc_delete_file', { path: `Letters/${kept}` })).toMatchObject({ success: false });
    expect(await read(`Letters/${kept}`)).toBe(CLOSING);
  });
});

describe('the temporary file that a save cut off by a crash leaves', () => {
  type About = { documentPresent?: string[]; noDocument?: string[] };
  const said = (list: keyof About, name: string) => jest.mocked(logger.child).mock.results
    .flatMap(({ value }) => (value as { warn: jest.Mock }).warn.mock.calls as Array<[string, About]>)
    .filter(([, about]) => about?.[list]?.includes(name));

  it('is named by the scan and stays; one of a save that is running is not named', async () => {
    const left = `.notes.md.${randomUUID()}.qtwrite`;
    const first = `.never saved.md.${randomUUID()}.qtwrite`;
    const long = new Date(Date.now() - 24 * 60 * 60_000);
    for (const name of [left, first]) {
      await fs.writeFile(at(name), NEW.slice(0, 20));
      await fs.utimes(at(name), long, long);
    }
    let running: string | undefined;
    await afterSync(async () => (await fs.readdir(root)).filter((name) => name.endsWith('.qtwrite')).length === 3, async () => {
      running = (await fs.readdir(root)).find((name) => name.endsWith('.qtwrite') && name !== left && name !== first);
      await fs.utimes(at(running!), long, long);
      await scan();
    });
    await writeFileWithMtimeCheck(onDiskAt('notes.md'), NEW);
    expect(running).toBeDefined();
    // Each by whether its document is there: only then is its text no loss.
    expect(said('documentPresent', left)).toEqual([[expect.stringContaining('may be deleted by hand'), { mountPointId: store, documentPresent: [left] }]]);
    expect(said('noDocument', first)).toEqual([[expect.not.stringContaining('may be deleted'), { mountPointId: store, noDocument: [first] }]]);
    expect([await read(left), await read(first)]).toEqual([NEW.slice(0, 20), NEW.slice(0, 20)]);
  });
});

it('a move of a file is no write over one', async () => {
  await moveFile({ sourceMountPointId: store, sourcePath: 'notes.md', destMountPointId: store, destPath: 'moved.md' });
  expect(await fs.readdir(root)).toEqual(['moved.md']);
});
