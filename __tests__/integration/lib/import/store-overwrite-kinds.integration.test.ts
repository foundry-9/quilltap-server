/**
 * When an overwriting import may replace what a document store holds (refactor
 * 5.1, S14.P9). An export of a store kept in a folder carries its settings and
 * no documents. Imported over the same store once that had been converted, it
 * emptied the store and had nothing to put back; while the store was still in
 * its folder, every link id, caption and meta went. So the contents are replaced
 * only when the file's store and the one here are both kept in the database.
 *
 * A real instance and real folders. The watcher's core is a stand-in that says
 * which watchers are open.
 */

const mockWatchers: Array<{ root: string; open: boolean }> = [];
jest.mock('@/lib/files/recursive-watcher', () => ({
  createRecursiveWatcher: jest.fn((spec: { root: string }) => {
    const made = { root: spec.root, open: true };
    mockWatchers.push(made);
    return { mode: 'native', close: () => { made.open = false; } };
  }),
}));

import '../../../helpers/real-instance-mocks';

// Nothing here is embedded, and the pass it starts would outlive the suite.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({ enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0) }));

import fsp from 'fs/promises';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { until, letStrayRefreshLand } from '../../helpers/background-work';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { convertStoreToDatabase, deconvertStoreToFilesystem } from '@/lib/mount-index/store-admin';
import { scanMountPoint } from '@/lib/mount-index/scanner';
import { startMountWatchers, stopMountWatchers } from '@/lib/mount-index/watcher';
import { getRepositories } from '@/lib/repositories/factory';
import { sha256OfBuffer, sha256OfString } from '@/lib/utils/sha256';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';

let instance: RealInstance;
let root: string;
let shelfDir: string;
let shelf: string;
let counter = 0;

const repos = () => getRepositories();
const options = { conflictStrategy: 'overwrite', includeMemories: false, includeRelatedEntities: false } as never;
const row = async () => (await repos().docMountPoints.findById(shelf)) as DocMountPoint;
const openWatchers = () => mockWatchers.filter((watcher) => watcher.open);

/** The store's own export, as a file read back. */
const exportShelf = async (): Promise<any> => assembleExportFromStream((async function* () {
  const selection = { type: 'document-stores', scope: 'selected', selectedIds: [shelf] } as never;
  for await (const record of streamExportRecords(selection)) yield JSON.parse(JSON.stringify(record));
})() as never);

const importOver = (file: any) => executeImport(SINGLE_USER_ID, file, options);

/** What must stay: each file by its link id, with its caption and what it reads. */
const heldFiles = () => (getRawMountIndexDatabase()!.prepare(
  `SELECT l.id, l.relativePath, l.description, f.sha256, f.source, m.source AS madeBy
     FROM doc_mount_file_links l
     JOIN doc_mount_files f ON f.id = l.fileId
     LEFT JOIN doc_mount_link_meta m ON m.linkId = l.id
    WHERE l.mountPointId = ? ORDER BY l.relativePath`,
).all(shelf));
const folderPaths = async () => (await repos().docMountFolders.findByMountPointId(shelf)).map((folder) => folder.path).sort();
const textOf = async (relativePath: string) =>
  (await repos().docMountDocuments.findByMountPointAndPath(shelf, relativePath))?.content;
const linkAt = (relativePath: string) => repos().docMountFileLinks.findByMountPointAndPath(shelf, relativePath);

/** An upload whose bytes the database keeps, whatever kind the store is. */
const keepUpload = (relativePath: string, text: string, description: string) => {
  const data = Buffer.from(text);
  return repos().docMountBlobs.create({
    mountPointId: shelf, relativePath, originalFileName: path.posix.basename(relativePath),
    originalMimeType: 'application/octet-stream', storedMimeType: 'application/octet-stream',
    sha256: sha256OfBuffer(data), description, data, normalizeImages: false,
  });
};
const uploadText = async (relativePath: string) => {
  const link = await linkAt(relativePath);
  return link ? (await repos().docMountBlobs.readDataByFileId(link.fileId))?.toString() : undefined;
};

const claimConversion = (status: 'idle' | 'converting' | 'deconverting') =>
  getRawMountIndexDatabase()!.prepare('UPDATE doc_mount_points SET conversionStatus = ? WHERE id = ?').run(status, shelf);

beforeAll(async () => { instance = await startRealInstance('store-overwrite-kinds', { template: true }); }, 240_000);
afterAll(async () => { await instance?.stop(); });

beforeEach(async () => {
  counter += 1;
  root = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'store-overwrite-kinds-')));
  shelfDir = path.join(root, 'shelf');
  await fsp.mkdir(path.join(shelfDir, 'charts'), { recursive: true });
  await fsp.writeFile(path.join(shelfDir, 'plan.md'), 'The first plan for the lighthouse.');
  await fsp.writeFile(path.join(shelfDir, 'charts', 'reef.txt'), 'Three fathoms at the reef.');
  shelf = (await repos().docMountPoints.create({
    name: `Shelf ${counter}`, basePath: shelfDir, mountType: 'filesystem', storeType: 'documents',
    includePatterns: ['*.md', '*.txt'], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  })).id;
  await scanMountPoint(await row());
  const reef = await linkAt('charts/reef.txt');
  getRawMountIndexDatabase()!.prepare('UPDATE doc_mount_file_links SET description = ? WHERE id = ?').run('Soundings by the keeper', reef!.id);
  await repos().docMountLinkMeta.upsertLinkMeta(reef!.id, { meta: { category: 'DOCUMENT', source: 'UPLOADED' } } as never);
  mockWatchers.length = 0;
});

afterEach(async () => {
  jest.restoreAllMocks();
  await letStrayRefreshLand();
  stopMountWatchers();
  claimConversion('idle');
  await repos().docMountPoints.update(shelf, { enabled: false });
  await fsp.rm(root, { recursive: true, force: true });
});

describe('a file made while the store was a folder', () => {
  it('leaves every document of the converted store, and updates its name and patterns', async () => {
    const file = await exportShelf();
    file.data.mountPoints[0].name = `Charts ${counter}`;
    file.data.mountPoints[0].excludePatterns = ['drafts'];
    await convertStoreToDatabase(shelf);
    const before = heldFiles();
    expect(before).toHaveLength(2);

    const result = await importOver(file);

    expect(heldFiles()).toEqual(before);
    expect(await textOf('plan.md')).toBe('The first plan for the lighthouse.');
    expect(await folderPaths()).toEqual(['charts']);
    expect(await row()).toMatchObject({
      name: `Charts ${counter}`, excludePatterns: ['drafts'], mountType: 'database', formerNames: [`Shelf ${counter}`],
    });
    expect(result.imported.documentStores).toBe(1);
    expect(result.warnings).toEqual([expect.stringMatching(new RegExp(`"Charts ${counter}".*left as they were.*Import as duplicates`))]);
  });

  it('leaves the index of a store that is still in its folder', async () => {
    const file = await exportShelf();
    const before = heldFiles();

    const result = await importOver(file);

    expect(heldFiles()).toEqual(before);
    expect(await folderPaths()).toEqual(['charts']);
    expect(result.warnings).toEqual([expect.stringContaining('left as they were')]);
  });

  it('writes the uploads it carries over the same paths, and no upload over a document', async () => {
    const kept = await keepUpload('manual.bin', 'old manual', 'The manual');
    await repos().docMountLinkMeta.upsertLinkMeta(kept.linkId, { meta: { category: 'IMAGE', source: 'GENERATED', width: 512 } } as never);
    await keepUpload('plan-upload.txt', 'an upload with a text name', '');
    const file = await exportShelf();
    expect(file.data.blobs).toHaveLength(2);
    await convertStoreToDatabase(shelf);
    const manual = (await linkAt('manual.bin'))!.id;
    await keepUpload('manual.bin', 'scribbled over', 'Scribbled');
    await repos().docMountLinkMeta.upsertLinkMeta(manual, { meta: { category: 'IMAGE', source: 'UPLOADED', width: 9 } } as never);
    await repos().docMountFileLinks.deleteWithGC((await linkAt('plan-upload.txt'))!.id);
    await repos().docMountFileLinks.linkDocumentContent({
      mountPointId: shelf, relativePath: 'plan-upload.txt', fileName: 'plan-upload.txt', folderId: null, fileType: 'txt',
      content: 'written here since', contentSha256: sha256OfString('written here since'), plainTextLength: 18, fileSizeBytes: 18,
    });

    const result = await importOver(file);

    expect(await uploadText('manual.bin')).toBe('old manual');
    expect(await linkAt('manual.bin')).toMatchObject({ id: manual, description: 'The manual' });
    expect((await repos().docMountLinkMeta.findByLinkIds([manual])).get(manual)).toMatchObject({ source: 'GENERATED', width: 512 });
    expect(await textOf('plan-upload.txt')).toBe('written here since');
    expect(await textOf('plan.md')).toBe('The first plan for the lighthouse.');
    expect(result.imported.documentStoreBlobs).toBe(1);
    expect(result.warnings).toEqual([
      expect.stringContaining('left as they were'), expect.stringContaining('"plan-upload.txt"'),
    ]);
  });
});

describe('the uploads in a file made while the store was a folder', () => {
  it.each(['is not on this computer', 'is a file'])('are written when the folder %s, by what the index lists', async (how) => {
    const manual = (await keepUpload('manual.bin', 'new manual', 'The manual')).linkId;
    await keepUpload('charts/tide.bin', 'tide table', 'Tides');
    const file = await exportShelf();
    file.data.blobs.push({ ...file.data.blobs[0], relativePath: 'plan.md', linkId: null, fileId: null, blobId: null });
    await keepUpload('manual.bin', 'old manual', 'Old');
    await repos().docMountFileLinks.deleteWithGC((await linkAt('charts/tide.bin'))!.id);
    const plan = await linkAt('plan.md');
    await fsp.rm(shelfDir, { recursive: true });
    if (how === 'is a file') await fsp.writeFile(shelfDir, 'in the way');

    const result = await importOver(file);

    expect(await uploadText('manual.bin')).toBe('new manual');
    expect(await linkAt('manual.bin')).toMatchObject({ id: manual, description: 'The manual' });
    expect(await uploadText('charts/tide.bin')).toBe('tide table');
    // A file of the folder, which may be there again tomorrow.
    expect(await linkAt('plan.md')).toMatchObject({ id: plan!.id, fileId: plan!.fileId, source: 'filesystem' });
    expect(result.imported.documentStoreBlobs).toBe(2);
    expect(result.warnings).toEqual([expect.stringContaining('left as they were'), expect.stringContaining('"plan.md"')]);
  });

  describe('that are hard links here', () => {
    let second: string;
    const row2 = () => repos().docMountFileLinks.findByMountPointAndPath(second, 'copy.bin');
    const text2 = async () => (await repos().docMountBlobs.readDataByFileId((await row2())!.fileId))?.toString();
    /** Another name for an upload of the shelf, in the store given. */
    const linkedName = async (from: string, mountPointId: string, relativePath: string) => {
      const made = await repos().docMountBlobs.create({
        mountPointId, relativePath, originalFileName: relativePath, originalMimeType: 'application/octet-stream',
        storedMimeType: 'application/octet-stream', sha256: sha256OfString((await uploadText(from))!),
        data: Buffer.from((await uploadText(from))!), description: 'Its own caption', normalizeImages: false,
      });
      expect(await repos().docMountFileLinks.bindLinkGroup((await linkAt(from))!.id, made.linkId)).not.toBeNull();
    };

    beforeEach(async () => {
      const { id: _id, createdAt: _c, updatedAt: _u, ...settings } = await row();
      second = (await repos().docMountPoints.create({
        ...settings, formerNames: [], name: `Second ${counter}`, mountType: 'database', basePath: '',
      })).id;
    });

    it('are replaced in this store alone', async () => {
      await keepUpload('manual.bin', 'old manual', 'The manual');
      const file = await exportShelf();
      await convertStoreToDatabase(shelf);
      await linkedName('manual.bin', second, 'copy.bin');
      await keepUpload('manual.bin', 'corrected since', 'Corrected');
      expect(await text2()).toBe('corrected since');
      const before = await row2();

      const result = await importOver(file);

      expect(await uploadText('manual.bin')).toBe('old manual');
      expect(await text2()).toBe('corrected since');
      // Neither is a hard link any more; nothing else of the other one changed.
      expect(await row2()).toEqual({ ...before, linkGroupId: null, updatedAt: expect.any(String) });
      expect((await linkAt('manual.bin'))!.linkGroupId ?? null).toBeNull();
      expect(result.imported.documentStoreBlobs).toBe(1);
    });

    it('stay hard links, and leave the other store as it is, when the bytes are the same', async () => {
      await keepUpload('manual.bin', 'old manual', 'The manual');
      const file = await exportShelf();
      await convertStoreToDatabase(shelf);
      await linkedName('manual.bin', second, 'copy.bin');
      const before = await row2();

      await importOver(file);

      expect(await row2()).toEqual(before);
      expect((await linkAt('manual.bin'))!.linkGroupId).toBe(before!.linkGroupId);
    });

    it('each get their own bytes when two names of this store were linked since', async () => {
      await keepUpload('manual.bin', 'the manual', '');
      await keepUpload('spare.bin', 'the spare', '');
      const file = await exportShelf();
      await convertStoreToDatabase(shelf);
      await linkedName('manual.bin', shelf, 'spare.bin');

      await importOver(file);

      expect([await uploadText('manual.bin'), await uploadText('spare.bin')]).toEqual(['the manual', 'the spare']);
    });
  });
});

describe('a file made while the store was in the database', () => {
  it('leaves a store that is a folder now as its folder has it', async () => {
    await convertStoreToDatabase(shelf);
    await keepUpload('charts/tide.bin', 'tide table', 'Tides');
    const file = await exportShelf();
    expect(file.data.documents).toHaveLength(2);
    // One that was never in this folder: its row would name a file that is not there.
    file.data.documents.push({ ...file.data.documents[0], relativePath: 'elsewhere/new.md', fileName: 'new.md', linkId: null, fileId: null });
    file.data.folders.push({ ...file.data.folders[0], id: crypto.randomUUID(), path: 'elsewhere', name: 'elsewhere' });
    await deconvertStoreToFilesystem(shelf, path.join(root, 'back'));
    await fsp.writeFile(path.join(root, 'back', 'charts', 'tide.bin'), 'tide table, corrected');
    const before = heldFiles();
    const foldersBefore = await folderPaths();

    const result = await importOver(file);

    expect(heldFiles()).toEqual(before);
    expect(await folderPaths()).toEqual(foldersBefore);
    expect(result.imported.documentStoreDocuments).toBe(0);
    expect(await fsp.readFile(path.join(root, 'back', 'charts', 'tide.bin'), 'utf8')).toBe('tide table, corrected');
    expect(result.warnings[0]).toMatch(/left as they were.*Import as duplicates/);
  });

  it('replaces the contents of one that is still there', async () => {
    await convertStoreToDatabase(shelf);
    const file = await exportShelf();
    await repos().docMountFileLinks.deleteWithGC((await linkAt('plan.md'))!.id);
    await repos().docMountFileLinks.linkDocumentContent({
      mountPointId: shelf, relativePath: 'since.md', fileName: 'since.md', folderId: null, fileType: 'markdown',
      content: 'Since the export.', contentSha256: sha256OfString('Since the export.'), plainTextLength: 17, fileSizeBytes: 17,
    });

    const result = await importOver(file);

    expect(result.warnings).toEqual([]);
    expect(await textOf('plan.md')).toBe('The first plan for the lighthouse.');
    expect(await textOf('since.md')).toBeUndefined();
    expect(result.imported.documentStoreDocuments).toBe(2);
  });

  it('replaces nothing when the settings cannot be written', async () => {
    await convertStoreToDatabase(shelf);
    const file = await exportShelf();
    const before = heldFiles();
    // Another window gives another store the name while the import runs.
    const listed = await repos().docMountPoints.findAll();
    file.data.mountPoints[0].name = `Harbor ${counter}`;
    const { id: _id, createdAt: _c, updatedAt: _u, ...settings } = await row();
    const other = await repos().docMountPoints.create({ ...settings, formerNames: [], name: `Harbor ${counter}` });
    jest.spyOn(repos().docMountPoints, 'findAll').mockResolvedValueOnce(listed);

    const result = await importOver(file);

    expect(heldFiles()).toEqual(before);
    expect((await row()).name).toBe(`Shelf ${counter}`);
    expect(result.warnings).toEqual([expect.stringContaining(`Harbor ${counter}`)]);
    await repos().docMountPoints.update(other.id, { enabled: false });
  });

  it('leaves the store alone when its row cannot be read again', async () => {
    await convertStoreToDatabase(shelf);
    const file = await exportShelf();
    const before = heldFiles();
    file.data.mountPoints[0].name = `Harbor ${counter}`;
    // The table goes bad once the stores have been listed.
    let mend = () => {};
    const listed = await repos().docMountPoints.findAll();
    jest.spyOn(repos().docMountPoints, 'findAll').mockImplementationOnce(async () => {
      mend = instance.breakTable('doc_mount_points');
      return listed;
    });

    // Later steps read the same table, so the import may fail as a whole.
    const said = await importOver(file).then((result) => result.warnings.join('\n'), (error: Error) => error.message);
    mend();

    expect(heldFiles()).toEqual(before);
    expect((await row()).name).toBe(`Shelf ${counter}`);
    expect(said).not.toBe('');
  });

  it('goes by the kind the store has when its turn comes', async () => {
    await convertStoreToDatabase(shelf);
    const file = await exportShelf();
    const listed = await repos().docMountPoints.findAll();
    await deconvertStoreToFilesystem(shelf, path.join(root, 'back'));
    const before = heldFiles();
    jest.spyOn(repos().docMountPoints, 'findAll').mockResolvedValueOnce(listed);

    await importOver(file);

    expect(heldFiles()).toEqual(before);
  });
});

describe('a store that is being converted', () => {
  it.each(['a folder', 'the database'])('keeps its settings and contents when the file is of a store in %s', async (kind) => {
    if (kind === 'the database') await convertStoreToDatabase(shelf);
    const file = await exportShelf();
    Object.assign(file.data.mountPoints[0], { name: `Charts ${counter}`, storeType: 'character', includePatterns: ['*.pdf'], enabled: false });
    file.data.blobs = [{
      mountPointId: shelf, relativePath: 'late.bin', originalFileName: 'late.bin', originalMimeType: 'application/octet-stream',
      storedMimeType: 'application/octet-stream', sizeBytes: 4, sha256: sha256OfString('late'), description: '',
      dataBase64: Buffer.from('late').toString('base64'),
    }];
    claimConversion(kind === 'the database' ? 'deconverting' : 'converting');
    const before = { store: await row(), files: heldFiles() };

    const result = await importOver(file);

    expect({ store: await row(), files: heldFiles() }).toEqual(before);
    expect(result.imported.documentStores).toBe(0);
    expect(result.warnings).toEqual([expect.stringMatching(new RegExp(`"Shelf ${counter}".*being converted`))]);
  });
});

describe('the watcher of a store in a folder', () => {
  beforeEach(async () => {
    await startMountWatchers();
    expect(openWatchers().map((watcher) => watcher.root)).toContain(shelfDir);
    mockWatchers.splice(0, mockWatchers.length, ...mockWatchers.filter((watcher) => watcher.root === shelfDir));
  });

  it('starts again when the patterns changed', async () => {
    const file = await exportShelf();
    file.data.mountPoints[0].excludePatterns = ['drafts'];

    await importOver(file);

    await until(() => mockWatchers.length === 2 && openWatchers().length === 1);
    expect(mockWatchers.map(({ root: at, open }) => [at, open])).toEqual([[shelfDir, false], [shelfDir, true]]);
  });

  it('is left running when only the name did', async () => {
    const file = await exportShelf();
    file.data.mountPoints[0].name = `Charts ${counter}`;

    await importOver(file);
    await letStrayRefreshLand();

    expect(mockWatchers.map(({ open }) => open)).toEqual([true]);
  });
});
