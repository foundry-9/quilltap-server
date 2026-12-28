/**
 * Two folders whose names differ only in letter case, and only one of them asked
 * for (S8.P1). A database store tells `Café` from `CAFÉ`, and a disk that keeps
 * case tells `Lore` from `lore`; a recursive delete, a copy and a move took the
 * files of both.
 *
 * A real instance and real folders. The cases on disk need a temporary folder
 * that tells the two apart: Linux and CI have one, and on macOS they are skipped
 * unless TMPDIR is on a case-sensitive volume.
 */

// Started and not waited for by a write, and it would outlive the suite.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));

import '../../../helpers/real-instance-mocks';
import fsSync, { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { copyFile } from '@/lib/mount-index/file-ops';
import { copyFolder, createFolder, deleteFolder, moveFolder } from '@/lib/mount-index/folder-ops';
import { scanMountPoint } from '@/lib/mount-index/scanner';
import { storeMountFile } from '@/lib/mount-index/store-file';

const diskKeepsCase = ((): boolean => {
  const probe = fsSync.mkdtempSync(path.join(os.tmpdir(), 'qt-case-'));
  try {
    fsSync.mkdirSync(path.join(probe, 'lore'));
    return !fsSync.existsSync(path.join(probe, 'Lore'));
  } finally {
    fsSync.rmSync(probe, { recursive: true, force: true });
  }
})();
const itOnTwinDisk = diskKeepsCase ? it : it.skip;
const itOnFoldingDisk = diskKeepsCase ? it.skip : it;

let instance: RealInstance;
let root: string;
let counter = 0;

const makeStore = async (name: string, basePath = '') => (await getRepositories().docMountPoints.create({
  name: `${name} ${counter}`, basePath, mountType: basePath ? 'filesystem' : 'database', storeType: 'documents',
  includePatterns: [], excludePatterns: [], enabled: true,
  lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
  fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
} as never)).id;
const put = (mountPointId: string, relativePath: string, text: string) =>
  storeMountFile({ mountPointId, relativePath, data: Buffer.from(text), collisionStrategy: 'overwrite', enqueueEmbedding: false });
/** An upload whose bytes the folder store keeps in the database, with nothing on disk. */
const putUpload = (mountPointId: string, relativePath: string) => storeMountFile({
  mountPointId, relativePath, data: Buffer.from('picture'), originalMimeType: 'image/webp',
  transcodeImages: false, extractText: false, assetStorage: 'database', collisionStrategy: 'overwrite',
});
const filesOf = async (mountPointId: string) =>
  (await getRepositories().docMountFileLinks.findByMountPointId(mountPointId)).map((l) => l.relativePath).sort();
const foldersOf = async (mountPointId: string) =>
  (await getRepositories().docMountFolders.findByMountPointId(mountPointId)).map((f) => f.path).sort();
const textOf = async (mountPointId: string, relativePath: string) =>
  (await getRepositories().docMountDocuments.findByMountPointAndPath(mountPointId, relativePath))?.content ?? null;
const scan = async (mountPointId: string) => scanMountPoint((await getRepositories().docMountPoints.findById(mountPointId))!);
const onDisk = (relativePath: string) => path.join(root, relativePath);
const read = (relativePath: string) => fs.readFile(onDisk(relativePath), 'utf-8').catch(() => null);
const write = async (relativePath: string, text: string) => {
  await fs.mkdir(path.dirname(onDisk(relativePath)), { recursive: true });
  await fs.writeFile(onDisk(relativePath), text);
};

beforeAll(async () => {
  instance = await startRealInstance('folder-twins', { template: true });
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

beforeEach(async () => {
  counter += 1;
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'folder-twins-store-'));
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe('L160: a database store with Café and CAFÉ', () => {
  let menu: string;
  let archive: string;

  beforeEach(async () => {
    menu = await makeStore('Menu');
    archive = await makeStore('Archive');
    await put(menu, 'Café/a.md', 'the small one');
    await put(menu, 'Café/Deep/c.md', 'below the small one');
    await put(menu, 'CAFÉ/b.md', 'the large one');
    await put(menu, 'CAFÉ/Deep/d.md', 'below the large one');
  });

  const expectTwinUntouched = async () => {
    expect(await textOf(menu, 'CAFÉ/b.md')).toBe('the large one');
    expect(await textOf(menu, 'CAFÉ/Deep/d.md')).toBe('below the large one');
    expect(await foldersOf(menu)).toEqual(expect.arrayContaining(['CAFÉ', 'CAFÉ/Deep']));
  };

  it('a recursive delete of one leaves the other', async () => {
    const { deletedFiles } = await deleteFolder({ mountPointId: menu, relativePath: 'Café', recursive: true });

    await expectTwinUntouched();
    expect(deletedFiles).toBe(2);
    expect(await filesOf(menu)).toEqual(['CAFÉ/Deep/d.md', 'CAFÉ/b.md']);
    expect(await foldersOf(menu)).toEqual(['CAFÉ', 'CAFÉ/Deep']);
  });

  it('a copy takes only the files of the one', async () => {
    const { files } = await copyFolder({ mountPointId: menu, fromPath: 'Café', destMountPointId: archive, toPath: 'Kept' });

    expect(files).toBe(2);
    expect(await filesOf(archive)).toEqual(['Kept/Deep/c.md', 'Kept/a.md']);
    await expectTwinUntouched();
  });

  it('a move to another store takes only the files of the one', async () => {
    await moveFolder({ mountPointId: menu, fromPath: 'Café', destMountPointId: archive, toPath: 'Kept' });

    await expectTwinUntouched();
    expect(await filesOf(archive)).toEqual(['Kept/Deep/c.md', 'Kept/a.md']);
    expect(await filesOf(menu)).toEqual(['CAFÉ/Deep/d.md', 'CAFÉ/b.md']);
  });

  it('one can be copied into the other, which is not itself', async () => {
    await copyFolder({ mountPointId: menu, fromPath: 'Café', toPath: 'CAFÉ/Small' });

    expect(await textOf(menu, 'CAFÉ/Small/a.md')).toBe('the small one');
    await expectTwinUntouched();
  });

  it('a folder typed in other ASCII letters is still the folder', async () => {
    await put(menu, 'Lore/x.md', 'x');

    await expect(copyFolder({ mountPointId: menu, fromPath: 'Lore', toPath: 'LORE/Inner' })).rejects.toMatchObject({ code: 'INVALID_PATH' });
    await copyFolder({ mountPointId: menu, fromPath: 'LORE', destMountPointId: archive, toPath: 'Kept' });
    await deleteFolder({ mountPointId: menu, relativePath: 'lore', recursive: true });

    expect(await filesOf(archive)).toEqual(['Kept/x.md']);
    expect(await textOf(menu, 'Lore/x.md')).toBeNull();
  });
});

describe('L160: the documents in a folder are asked for by the store\'s rule', () => {
  const inFolder = async (store: string, folder: string, extension?: string, options?: { recursive?: boolean }) =>
    (await getRepositories().docMountDocuments.findManyByMountPointsInFolder([store], folder, extension, options))
      .map((d) => d.relativePath).sort();
  const containing = async (folder: string, extension: string, needle: string) =>
    (await getRepositories().docMountDocuments.findManyInFolderContaining(folder, extension, [needle]))
      .map((d) => d.relativePath).sort();

  it('finds Été, and tells Café from CAFÉ', async () => {
    const menu = await makeStore('Menu');
    const needle = `needle-${counter}`;
    for (const file of ['Été/a.md', 'Café/a.md', 'Café/Deep/c.md', 'CAFÉ/b.md', 'Lore/x.MD', 'my_notes/n.md', 'myXnotes/o.md']) {
      await put(menu, file, `${file} ${needle}`);
    }

    expect(await inFolder(menu, 'Été')).toEqual(['Été/a.md']);
    expect(await inFolder(menu, 'été')).toEqual([]);
    expect(await inFolder(menu, 'CAFÉ')).toEqual(['CAFÉ/b.md']);
    expect(await inFolder(menu, 'cafÉ')).toEqual(['CAFÉ/b.md']);
    expect(await inFolder(menu, 'Café')).toEqual(['Café/a.md']);
    expect(await inFolder(menu, 'Café', '', { recursive: true })).toEqual(['Café/Deep/c.md', 'Café/a.md']);
    expect(await inFolder(menu, 'lore')).toEqual(['Lore/x.MD']);
    expect(await inFolder(menu, 'my_notes')).toEqual(['my_notes/n.md']);
    expect(await inFolder(menu, 'Lore', '.json')).toEqual([]);

    expect(await containing('Été', '.md', needle)).toEqual(['Été/a.md']);
    expect(await containing('CAFÉ', '.md', needle)).toEqual(['CAFÉ/b.md']);
    expect(await containing('Café', '.md', needle)).toEqual(['Café/Deep/c.md', 'Café/a.md']);
    expect(await containing('LORE', '.md', needle)).toEqual(['Lore/x.MD']);
    expect(await containing('my_notes', '.md', needle)).toEqual(['my_notes/n.md']);
  });
});

describe('L160: a folder store with Lore and lore on disk', () => {
  let shelf: string;
  let archive: string;

  beforeEach(async () => {
    shelf = await makeStore('Shelf', root);
    archive = await makeStore('Archive');
  });

  const TWIN_FILES = ['lore/Deep/d.md', 'lore/Only/e.md', 'lore/b.md'];
  const makeTwins = async () => {
    await write('Lore/a.md', 'upper');
    await write('Lore/Deep/c.md', 'below upper');
    await write('lore/b.md', 'lower');
    await write('lore/Deep/d.md', 'below lower');
    await write('lore/Only/e.md', 'only in lower');
    await scan(shelf);
    expect(await filesOf(shelf)).toEqual(['Lore/Deep/c.md', 'Lore/a.md', ...TWIN_FILES]);
  };
  const expectTwinUntouched = async () => {
    expect(await read('lore/b.md')).toBe('lower');
    expect(await read('lore/Deep/d.md')).toBe('below lower');
    expect(await filesOf(shelf)).toEqual(expect.arrayContaining(TWIN_FILES));
  };
  /** The index has one folder row for both names; the files that stay must not hang from one that went. */
  const expectTwinFiled = async () => {
    const { docMountFileLinks, docMountFolders } = getRepositories();
    for (const [file, folder] of [['lore/b.md', 'lore'], ['lore/Deep/d.md', 'lore/Deep'], ['lore/Only/e.md', 'lore/Only']]) {
      const link = await docMountFileLinks.findByMountPointAndPath(shelf, file);
      expect((await docMountFolders.findById(link!.folderId!))?.path).toBe(folder);
    }
  };

  itOnTwinDisk('a recursive delete of one leaves the other', async () => {
    await makeTwins();
    await deleteFolder({ mountPointId: shelf, relativePath: 'Lore', recursive: true });

    await expectTwinUntouched();
    expect(await read('Lore/a.md')).toBeNull();
    expect(await filesOf(shelf)).toEqual(TWIN_FILES);
    await expectTwinFiled();
  });

  itOnTwinDisk('so does a delete of the other one, whichever has the folder row', async () => {
    await makeTwins();
    await deleteFolder({ mountPointId: shelf, relativePath: 'lore', recursive: true });

    expect([await read('Lore/a.md'), await read('Lore/Deep/c.md')]).toEqual(['upper', 'below upper']);
    expect(await filesOf(shelf)).toEqual(['Lore/Deep/c.md', 'Lore/a.md']);
    expect(await fs.readdir(root)).toEqual(['Lore']);
    expect(await foldersOf(shelf)).toEqual(['Lore', 'Lore/Deep']);
  });

  itOnTwinDisk('a copy takes only the files of the one', async () => {
    await makeTwins();
    const { files, leftOut } = await copyFolder({ mountPointId: shelf, fromPath: 'Lore', destMountPointId: archive, toPath: 'Kept' });

    expect({ files, leftOut }).toEqual({ files: 2, leftOut: [] });
    expect(await filesOf(archive)).toEqual(['Kept/Deep/c.md', 'Kept/a.md']);
    await expectTwinUntouched();
  });

  itOnTwinDisk('a move to another store takes only the files of the one', async () => {
    await makeTwins();
    await moveFolder({ mountPointId: shelf, fromPath: 'Lore', destMountPointId: archive, toPath: 'Kept' });

    await expectTwinUntouched();
    expect(await filesOf(archive)).toEqual(['Kept/Deep/c.md', 'Kept/a.md']);
    expect(await foldersOf(archive)).toEqual(['Kept', 'Kept/Deep']);
    await expectTwinFiled();
  });

  itOnTwinDisk('a rename in the store leaves the entries of the other', async () => {
    await makeTwins();
    await moveFolder({ mountPointId: shelf, fromPath: 'Lore', toPath: 'Legends' });

    await expectTwinUntouched();
    expect(await filesOf(shelf)).toEqual(['Legends/Deep/c.md', 'Legends/a.md', ...TWIN_FILES]);
    await expectTwinFiled();
  });

  itOnTwinDisk('so does a rename onto a folder the index already has a row for', async () => {
    await makeTwins();
    // Left by a directory long gone.
    await getRepositories().docMountFolders.create({ mountPointId: shelf, parentId: null, name: 'Legends', path: 'Legends' });

    await moveFolder({ mountPointId: shelf, fromPath: 'Lore', toPath: 'Legends' });

    await expectTwinUntouched();
    expect(await filesOf(shelf)).toEqual(['Legends/Deep/c.md', 'Legends/a.md', ...TWIN_FILES]);
    await expectTwinFiled();
    expect(await foldersOf(shelf)).toEqual(['Legends', 'Legends/Deep', 'lore', 'lore/Deep', 'lore/Only']);
  });

  itOnTwinDisk('one can be moved into the other', async () => {
    await makeTwins();
    await moveFolder({ mountPointId: shelf, fromPath: 'Lore', toPath: 'lore/Inner' });

    await expectTwinUntouched();
    expect(await filesOf(shelf)).toEqual(['lore/Deep/d.md', 'lore/Inner/Deep/c.md', 'lore/Inner/a.md', 'lore/Only/e.md', 'lore/b.md']);
    await expectTwinFiled();
    const rows = await getRepositories().docMountFolders.findByMountPointId(shelf);
    const inner = rows.find((row) => row.path === 'lore/Inner')!;
    expect(rows.find((row) => row.id === inner.parentId)?.path).toBe('lore');
  });

  itOnTwinDisk('a folder that is not there does not stand for its twin', async () => {
    await write('lore/b.md', 'lower');
    await scan(shelf);

    await expect(deleteFolder({ mountPointId: shelf, relativePath: 'Lore', recursive: true })).rejects.toMatchObject({ code: expect.any(String) });
    await expect(moveFolder({ mountPointId: shelf, fromPath: 'Lore', toPath: 'Legends' })).rejects.toMatchObject({ code: 'SOURCE_NOT_FOUND' });

    expect(await read('lore/b.md')).toBe('lower');
    expect(await filesOf(shelf)).toEqual(['lore/b.md']);
    expect(await foldersOf(shelf)).toEqual(['lore']);
  });

  itOnTwinDisk('a file beside its indexed twin is named as not indexed', async () => {
    await write('Lore/a.md', 'indexed');
    await scan(shelf);
    await write('Lore/A.md', 'not indexed');

    await expect(deleteFolder({ mountPointId: shelf, relativePath: 'Lore', recursive: true })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await read('Lore/a.md')).toBe('indexed');
    const { leftOut } = await copyFolder({ mountPointId: shelf, fromPath: 'Lore', destMountPointId: archive, toPath: 'Kept' });
    expect(leftOut).toEqual(['Lore/A.md']);
  });

  itOnTwinDisk('nothing is copied onto a folder the index would confuse with the new one', async () => {
    await makeTwins();
    await write('Other/z.md', 'z');
    await fs.rm(onDisk('lore'), { recursive: true });
    await scan(shelf);

    await expect(copyFolder({ mountPointId: shelf, fromPath: 'Other', toPath: 'lore' })).rejects.toMatchObject({ code: 'DEST_EXISTS' });
  });

  itOnTwinDisk('café.md can be copied to CAFÉ.md', async () => {
    await write('café.md', 'small');
    await scan(shelf);
    const copy = (force: boolean) => copyFile({ sourceMountPointId: shelf, sourcePath: 'café.md', destMountPointId: shelf, destPath: 'CAFÉ.md', force });

    await copy(false);
    expect(await read('CAFÉ.md')).toBe('small');
    await expect(copy(false)).rejects.toMatchObject({ code: 'DEST_EXISTS' });
    await write('CAFÉ.md', 'LARGE');
    await copy(true);
    expect([await read('café.md'), await read('CAFÉ.md')]).toEqual(['small', 'small']);
    await write('notes.md', 'one row in the index');
    await scan(shelf);
    await expect(copyFile({ sourceMountPointId: shelf, sourcePath: 'notes.md', destMountPointId: shelf, destPath: 'NOTES.md', force: true }))
      .rejects.toMatchObject({ code: 'INVALID_PATH' });
  });

  itOnFoldingDisk('café.md is not copied onto itself as CAFÉ.md', async () => {
    await write('café.md', 'small');
    await scan(shelf);
    await expect(copyFile({ sourceMountPointId: shelf, sourcePath: 'café.md', destMountPointId: shelf, destPath: 'CAFÉ.md', force: true }))
      .rejects.toMatchObject({ code: 'INVALID_PATH' });
  });

  it('a rename that changes only the case takes every entry along', async () => {
    await write('Lore/a.md', 'a');
    await write('Lore/Deep/c.md', 'c');
    await scan(shelf);

    await moveFolder({ mountPointId: shelf, fromPath: 'Lore', toPath: 'LORE' });

    expect(await fs.readdir(root)).toEqual(['LORE']);
    expect(await filesOf(shelf)).toEqual(['LORE/Deep/c.md', 'LORE/a.md']);
    expect(await foldersOf(shelf)).toEqual(['LORE', 'LORE/Deep']);
  });

  itOnFoldingDisk('a folder typed in another case is still the folder', async () => {
    await write('Lore/a.md', 'a');
    await write('Café/b.md', 'b');
    await scan(shelf);

    await copyFolder({ mountPointId: shelf, fromPath: 'CAFÉ', destMountPointId: archive, toPath: 'Kept' });
    await moveFolder({ mountPointId: shelf, fromPath: 'lore', toPath: 'Legends' });
    await deleteFolder({ mountPointId: shelf, relativePath: 'CAFÉ', recursive: true });

    expect(await filesOf(archive)).toEqual(['Kept/b.md']);
    expect(await filesOf(shelf)).toEqual(['Legends/a.md']);
  });

  itOnFoldingDisk('entries under an older accented spelling of the folder go with it', async () => {
    await write('Café/b.md', 'b');
    await scan(shelf);
    await fs.rename(onDisk('Café'), onDisk('CAFÉ'));

    // The index still says Café, and the disk says that is the folder.
    await moveFolder({ mountPointId: shelf, fromPath: 'CAFÉ', toPath: 'Tavern' });

    expect(await filesOf(shelf)).toEqual(['Tavern/b.md']);
  });

  it('an upload with nothing on disk goes with its folder', async () => {
    await createFolder({ mountPointId: shelf, relativePath: 'Pictures' });
    await putUpload(shelf, 'pictures/map.webp');
    await write('Pictures/a.md', 'a');
    await scan(shelf);

    await expect(deleteFolder({ mountPointId: shelf, relativePath: 'Pictures' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await moveFolder({ mountPointId: shelf, fromPath: 'Pictures', toPath: 'Maps' });
    expect(await filesOf(shelf)).toEqual(['Maps/a.md', 'Maps/map.webp']);
    await deleteFolder({ mountPointId: shelf, relativePath: 'Maps', recursive: true });
    expect(await filesOf(shelf)).toEqual([]);
  });
});
