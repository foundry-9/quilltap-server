/**
 * An import with Skip adds to a document store that is here what the store lacks,
 * and changes nothing that the store has (refactor 5.1, S14.P32, #1701). It wrote
 * every document, folder and upload of the file over what was there.
 *
 * "Has" goes by the path, as the store compares paths: without regard to the case
 * of the letters A to Z, and with any other difference a difference.
 *
 * A real instance, and a real folder for the store that is kept in one.
 */

jest.mock('@/lib/files/recursive-watcher', () => ({
  createRecursiveWatcher: jest.fn(() => ({ mode: 'native', close: () => {} })),
}));

import '../../../helpers/real-instance-mocks';

// Nothing here is embedded, and the pass it starts would outlive the suite.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({ enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0) }));

import fsp from 'fs/promises';
import os from 'os';
import path from 'path';

import { whileReadsFail } from '../../../helpers/failing-reads';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { importDocumentStores } from '@/lib/import/quilltap-import/import-document-stores';
import { createIdMappingState } from '@/lib/import/quilltap-import/types';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { executeCascadeDelete } from '@/lib/cascade-delete';
import { ensureFolderPath } from '@/lib/mount-index/folder-paths';
import { deconvertStoreToFilesystem } from '@/lib/mount-index/store-admin';
import { stopMountWatchers } from '@/lib/mount-index/watcher';
import { getRepositories } from '@/lib/repositories/factory';
import { sha256OfBuffer, sha256OfString } from '@/lib/utils/sha256';

type Strategy = 'skip' | 'overwrite' | 'duplicate';

let instance: RealInstance | undefined;
let counter = 0;
/** The store "Tide Tables", kept in the database. */
let tables: string;

const repos = () => getRepositories();
const index = () => getRawMountIndexDatabase()!;

const newStore = async (name: string): Promise<string> => (await repos().docMountPoints.create({
  name, basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [], enabled: true,
  lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
  fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
} as never)).id;
const write = async (relativePath: string, content: string, store = tables): Promise<string> =>
  (await repos().docMountFileLinks.linkDocumentContent({
    mountPointId: store, relativePath, fileName: path.posix.basename(relativePath), folderId: null, fileType: 'markdown', content,
    contentSha256: sha256OfString(content), plainTextLength: content.length, fileSizeBytes: Buffer.byteLength(content),
  })).link.id;
const upload = async (relativePath: string, text: string, description = '', store = tables): Promise<string> => {
  const data = Buffer.from(text);
  return (await repos().docMountBlobs.create({
    mountPointId: store, relativePath, originalFileName: path.posix.basename(relativePath), originalMimeType: 'application/octet-stream',
    storedMimeType: 'application/octet-stream', sha256: sha256OfBuffer(data), description, data, normalizeImages: false,
  })).linkId;
};
const linkAt = (relativePath: string, store = tables) => repos().docMountFileLinks.findByMountPointAndPath(store, relativePath);
const remove = async (relativePath: string) => repos().docMountFileLinks.deleteWithGC((await linkAt(relativePath))!.id);
const textAt = async (relativePath: string, store = tables) =>
  (await repos().docMountDocuments.findByMountPointAndPath(store, relativePath))?.content;
const bytesAt = async (relativePath: string, store = tables) => {
  const link = await linkAt(relativePath, store);
  return link ? (await repos().docMountBlobs.readDataByFileId(link.fileId))?.toString() : undefined;
};
const filesOf = (store = tables) => (index().prepare(
  'SELECT relativePath FROM doc_mount_file_links WHERE mountPointId = ? ORDER BY relativePath',
).all(store) as Array<{ relativePath: string }>).map((row) => row.relativePath);
const foldersOf = (store = tables) => (index().prepare(
  'SELECT path FROM doc_mount_folders WHERE mountPointId = ? ORDER BY path',
).all(store) as Array<{ path: string }>).map((row) => row.path);

/** Every row of a store's files and folders, as it is stored: bytes, captions, flags, dates, groups, meta and subjects. */
const everythingOf = (store = tables) => {
  const of = (sql: string) => index().prepare(sql).all(store);
  const links = '(SELECT id FROM doc_mount_file_links WHERE mountPointId = ?)';
  return {
    links: of('SELECT l.*, f.sha256, f.source FROM doc_mount_file_links l JOIN doc_mount_files f ON f.id = l.fileId WHERE l.mountPointId = ? ORDER BY l.id'),
    folders: of('SELECT * FROM doc_mount_folders WHERE mountPointId = ? ORDER BY id'),
    meta: of(`SELECT * FROM doc_mount_link_meta WHERE linkId IN ${links} ORDER BY linkId`),
    subjects: of(`SELECT * FROM doc_mount_link_subjects WHERE linkId IN ${links} ORDER BY linkId, subjectId`),
  };
};

/** The store's own export, as a file read back. */
const exported = async (...stores: string[]): Promise<any> => assembleExportFromStream((async function* () {
  const selection = { type: 'document-stores', scope: 'selected', selectedIds: stores.length > 0 ? stores : [tables] } as never;
  for await (const record of streamExportRecords(selection)) yield JSON.parse(JSON.stringify(record));
})() as never);
const bringIn = (file: any, conflictStrategy: Strategy = 'skip') =>
  executeImport(SINGLE_USER_ID, file, { conflictStrategy, includeMemories: false, includeRelatedEntities: false } as never);

/** Add a store that is not here to a file, with one document. */
function withNewStore(file: any): string {
  const id = crypto.randomUUID();
  file.data.mountPoints.push({ ...file.data.mountPoints[0], id, name: `Pilot Books ${counter}` });
  file.data.documents.push({
    mountPointId: id, relativePath: 'pilot.md', fileName: 'pilot.md', fileType: 'markdown', content: 'Keep the spire on the port bow.',
    contentSha256: sha256OfString('Keep the spire on the port bow.'), plainTextLength: 31, folderId: null,
  });
  return id;
}

beforeAll(async () => { instance = await startRealInstance('store-skip', { template: true }); }, 240_000);
beforeEach(async () => {
  counter += 1;
  tables = await newStore(`Tide Tables ${counter}`);
});
afterEach(() => { jest.restoreAllMocks(); });
afterAll(async () => {
  stopMountWatchers();
  await instance?.stop();
});

describe('what the store has', () => {
  it('a document edited since the export keeps the edit (#1701)', async () => {
    await write('a.md', 'as exported');
    const file = await exported();
    await write('a.md', 'edited here since');
    const before = everythingOf();

    const result = await bringIn(file);

    expect(await textAt('a.md')).toBe('edited here since');
    expect(everythingOf()).toEqual(before);
    expect(result).toMatchObject({
      success: true,
      imported: { documentStores: 0, documentStoreDocuments: 0 },
      skipped: { documentStores: 1, documentStoreDocuments: 1 },
    });
    expect(result.warnings).toEqual([]);
  });

  it('an upload keeps its bytes and its caption', async () => {
    await upload('art/quay.bin', 'the quay as exported', 'The quay');
    const file = await exported();
    await upload('art/quay.bin', 'the quay, repaired', 'The quay after the storm');
    const before = everythingOf();

    const result = await bringIn(file);

    expect(await bytesAt('art/quay.bin')).toBe('the quay, repaired');
    expect(everythingOf()).toEqual(before);
    expect(result).toMatchObject({
      imported: { documentStoreFolders: 0, documentStoreBlobs: 0 }, skipped: { documentStoreFolders: 1, documentStoreBlobs: 1 },
    });
  });

  it('frontmatter, dates, details and subjects stay its own, also where it has none and the file has', async () => {
    const closed = await write('closed.md', '---\ncharacter_read: true\n---\nHigh water at six.');
    const plain = await write('plain.md', 'Low water at noon.');
    for (const linkId of [closed, plain]) {
      await repos().docMountLinkMeta.upsertLinkMeta(linkId, { meta: { category: 'DOCUMENT', source: 'UPLOADED' } as never, subjects: [crypto.randomUUID()] });
    }
    const file = await exported();
    expect(file.data.linkMeta).toHaveLength(2);
    await write('closed.md', '---\ncharacter_read: false\n---\nHigh water at six.');
    for (const linkId of [closed, plain]) await repos().docMountFileLinks.setLinkTimestamps(linkId, { lastModified: '2026-02-03T04:05:06.000Z' });
    for (const table of ['doc_mount_link_meta', 'doc_mount_link_subjects']) index().prepare(`DELETE FROM ${table} WHERE linkId = ?`).run(plain);
    const before = everythingOf();

    await bringIn(file);

    expect(await linkAt('closed.md')).toMatchObject({ allowCharacterRead: false, lastModified: '2026-02-03T04:05:06.000Z' });
    expect(everythingOf()).toEqual(before);
  });

  it('is found under another spelling of its path, as the store compares paths', async () => {
    await ensureFolderPath(tables, 'Notes/Empty');
    await write('Notes/Tide.md', 'as exported');
    await write('Notes/Moon.md', 'as exported');
    const file = await exported();
    file.data.documents.find((doc: any) => doc.relativePath === 'Notes/Tide.md').relativePath = 'NOTES/tide.MD';
    file.data.documents.find((doc: any) => doc.relativePath === 'Notes/Moon.md').relativePath = './Notes//Moon.md';
    file.data.folders.find((folder: any) => folder.path === 'Notes/Empty').path = 'notes/EMPTY/';
    await write('Notes/Tide.md', 'edited here since');
    await write('Notes/Moon.md', 'edited here since');
    const before = everythingOf();

    const result = await bringIn(file);

    expect(everythingOf()).toEqual(before);
    expect(result.warnings).toEqual([]);
    expect(result.skipped).toMatchObject({ documentStoreDocuments: 2, documentStoreFolders: 2 });
  });

  it('is asked for once, and not for each file of the import', async () => {
    const MANY = 3000;
    await write('a.md', 'as exported');
    const few = await exported();
    const many = structuredClone(few);
    many.data.documents = Array.from({ length: MANY }, (_, n) => {
      const content = `Tide ${n}`;
      return {
        ...few.data.documents[0], relativePath: `t${n}.md`, fileName: `t${n}.md`, content, contentSha256: sha256OfString(content),
        plainTextLength: content.length, linkId: crypto.randomUUID(), fileId: crypto.randomUUID(),
      };
    });
    expect((await bringIn(many)).imported.documentStoreDocuments).toBe(MANY);
    /** How many reads of the links an import of a file makes. */
    const readsOf = async (file: any) => {
      let reads = 0;
      const { result } = await whileReadsFail(index(), (sql) => {
        if (/\bdoc_mount_file_links\b/.test(sql)) reads += 1;
        return false;
      }, () => bringIn(file));
      return { reads, result: result! };
    };

    const small = await readsOf(few);
    const large = await readsOf(many);

    expect(large.reads).toBeLessThan(small.reads + 20);
    expect(large.result.skipped.documentStoreDocuments).toBe(MANY);
  }, 120_000);
});

describe('what the store lacks', () => {
  it('a document, an empty folder, a folder with its document and an upload arrive, and nothing else changes', async () => {
    await write('a.md', 'as exported');
    await write('gone.md', 'the old soundings');
    await write('Lore/b.md', 'the drowned bell');
    await ensureFolderPath(tables, 'Empty');
    await upload('art/quay.bin', 'the quay', 'The quay');
    await upload('art/mole.bin', 'the mole', 'The mole');
    const file = await exported();
    for (const relativePath of ['gone.md', 'Lore/b.md', 'art/mole.bin']) await remove(relativePath);
    for (const folder of ['Lore', 'Empty']) index().prepare('DELETE FROM doc_mount_folders WHERE mountPointId = ? AND path = ?').run(tables, folder);
    await write('a.md', 'edited here since');
    await write('Since/new.md', 'written since the export');
    const before = everythingOf();

    const result = await bringIn(file);

    expect(await textAt('a.md')).toBe('edited here since');
    expect([await textAt('gone.md'), await textAt('Lore/b.md'), await bytesAt('art/mole.bin')]).toEqual(['the old soundings', 'the drowned bell', 'the mole']);
    expect((await linkAt('art/mole.bin'))!.description).toBe('The mole');
    expect(filesOf()).toEqual(['Lore/b.md', 'Since/new.md', 'a.md', 'art/mole.bin', 'art/quay.bin', 'gone.md']);
    expect(foldersOf()).toEqual(['Empty', 'Lore', 'Since', 'art']);
    const after = everythingOf();
    expect(after.links).toEqual(expect.arrayContaining(before.links));
    expect(after.folders).toEqual(expect.arrayContaining(before.folders));
    expect(result.warnings).toEqual([]);
    expect(result.imported).toMatchObject({ documentStores: 0, documentStoreFolders: 2, documentStoreDocuments: 2, documentStoreBlobs: 1 });
    expect(result.skipped).toMatchObject({ documentStores: 1, documentStoreFolders: 1, documentStoreDocuments: 1, documentStoreBlobs: 1 });

    const again = await bringIn(file);

    expect(everythingOf()).toEqual(after);
    expect(again.imported).toMatchObject({ documentStoreFolders: 0, documentStoreDocuments: 0, documentStoreBlobs: 0 });
    expect(again.skipped).toMatchObject({ documentStoreFolders: 3, documentStoreDocuments: 3, documentStoreBlobs: 2 });
  });

  it('one that is put there while the import runs is left as it was put', async () => {
    await write('a.md', 'a as exported');
    await write('b.md', 'b as exported');
    await upload('c.bin', 'c as exported');
    const file = await exported();
    for (const relativePath of ['a.md', 'b.md', 'c.bin']) await remove(relativePath);
    // Another window saves two of them while the import writes the first.
    const links = repos().docMountFileLinks;
    const real = links.linkDocumentContent.bind(links) as (input: any) => Promise<any>;
    let saved = false;
    jest.spyOn(links, 'linkDocumentContent').mockImplementation((async (input: any) => {
      if (!saved && input.relativePath === 'a.md') {
        saved = true;
        await write('b.md', 'typed meanwhile');
        await upload('c.bin', 'dropped in meanwhile');
      }
      return real(input);
    }) as never);

    const result = await bringIn(file);

    expect([await textAt('a.md'), await textAt('b.md'), await bytesAt('c.bin')]).toEqual(['a as exported', 'typed meanwhile', 'dropped in meanwhile']);
    expect(result.imported).toMatchObject({ documentStoreDocuments: 1, documentStoreBlobs: 0 });
    expect(result.skipped).toMatchObject({ documentStoreDocuments: 1, documentStoreBlobs: 1 });
    expect(result.warnings).toEqual([]);
  });

  it('a document that was a hard link of one that is here arrives as a file of its own, and a warning says so', async () => {
    const first = await write('a.md', 'the one text');
    const second = await write('b.md', 'the one text');
    await repos().docMountFileLinks.bindLinkGroup(first, second);
    const file = await exported();
    await remove('b.md');
    await write('a.md', 'edited here since');
    const before = everythingOf();

    const result = await bringIn(file);

    expect([await textAt('a.md'), await textAt('b.md')]).toEqual(['edited here since', 'the one text']);
    expect((await linkAt('b.md'))!.linkGroupId ?? null).toBeNull();
    expect(everythingOf().links).toEqual(expect.arrayContaining(before.links));
    expect(result.warnings).toEqual([
      '"b.md" was a hard link of "a.md" and was not linked again, so they are now separate files: "a.md" was here already and is left as it is.',
    ]);
  });

  it('guard: two spellings that the store tells apart are two files', async () => {
    await write('Caf\u00e9.md', 'in one code point');
    const file = await exported();
    file.data.documents[0].relativePath = 'Cafe\u0301.md';
    file.data.documents[0].fileName = 'Cafe\u0301.md';
    file.data.documents[0].linkId = crypto.randomUUID();

    const result = await bringIn(file);

    expect(filesOf()).toEqual(['Cafe\u0301.md', 'Caf\u00e9.md']);
    expect(result.imported.documentStoreDocuments).toBe(1);
  });

  it('guard: a file whose path is a folder here takes the next free name, as in any import', async () => {
    await write('Maps/harbor.md', 'mine');
    const file = await exported();
    const content = 'A list of maps.';
    file.data.folders = [];
    file.data.documents = [{
      ...file.data.documents[0], relativePath: 'Maps', fileName: 'Maps', content, contentSha256: sha256OfString(content),
      plainTextLength: content.length, folderId: null, linkId: crypto.randomUUID(), fileId: crypto.randomUUID(),
    }];

    const result = await bringIn(file);

    expect(filesOf()).toEqual(['Maps (2)', 'Maps/harbor.md']);
    expect(result.warnings).toEqual(['"Maps" is a folder in the store, so the file of that name was imported as "Maps (2)".']);
  });
});

describe('when the store takes nothing', () => {
  it.each([
    ['files', /\bdoc_mount_file_links\b/],
    ['folders', /\bFROM\s+"?doc_mount_folders"?/i],
  ])('because its %s cannot be read: nothing is written into it, one warning names it, and the other stores go on', async (_what, table) => {
    await ensureFolderPath(tables, 'Lore');
    await write('a.md', 'as exported');
    await write('b.md', 'as exported');
    await upload('c.bin', 'as exported');
    const file = await exported();
    const pilot = withNewStore(file);
    await write('a.md', 'edited here since');
    await write('b.md', 'edited here since');
    await remove('c.bin');
    const before = everythingOf();

    const { result, hits } = await whileReadsFail(
      index(), (sql, args) => table.test(sql) && args.includes(tables), () => bringIn(file), 1,
    );

    expect(hits).toBeGreaterThan(0);
    expect(everythingOf()).toEqual(before);
    expect(result!.success).toBe(true);
    expect(result!.warnings).toEqual([
      expect.stringMatching(new RegExp(`^No files were imported into the document store "Tide Tables ${counter}", because what it holds could not be read: `)),
    ]);
    expect(result!.imported).toMatchObject({ documentStoreFolders: 0, documentStoreDocuments: 1, documentStoreBlobs: 0 });
    expect(await textAt('pilot.md', pilot)).toBe('Keep the spire on the port bow.');
  });

  it('guard: because it is frozen: it gets nothing, missing or not, and a warning says so', async () => {
    await write('a.md', 'as exported');
    await write('b.md', 'as exported');
    const file = await exported();
    await write('a.md', 'edited here since');
    await remove('b.md');
    await repos().docMountPoints.update(tables, { enabled: false });
    const before = everythingOf();

    const result = await bringIn(file);

    expect(everythingOf()).toEqual(before);
    expect(result.warnings).toEqual([expect.stringMatching(new RegExp(`^No files were imported .*"Tide Tables ${counter}", because it is frozen or being converted`))]);
  });
});

describe('a store that is kept in a folder now', () => {
  let root: string;
  beforeEach(async () => { root = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'store-skip-'))); });
  afterEach(async () => {
    await repos().docMountPoints.update(tables, { enabled: false });
    await fsp.rm(root, { recursive: true, force: true });
  });

  it('keeps its files and gets the uploads it lacks; a document it lacks is left out, with a warning', async () => {
    await write('a.md', 'as exported');
    await write('gone.md', 'the old soundings');
    await upload('manual.bin', 'the manual');
    await upload('late.bin', 'the late edition', 'Late');
    const file = await exported();
    await remove('gone.md');
    await remove('late.bin');
    await deconvertStoreToFilesystem(tables, path.join(root, 'tables'));
    const before = everythingOf();

    const result = await bringIn(file);

    expect(filesOf()).toEqual(['a.md', 'late.bin', 'manual.bin']);
    expect(everythingOf().links).toEqual(expect.arrayContaining(before.links));
    expect(await bytesAt('late.bin')).toBe('the late edition');
    expect((await fsp.readdir(path.join(root, 'tables'))).filter((name) => !name.startsWith('.')).sort()).toEqual(['a.md', 'manual.bin']);
    expect(result.imported).toMatchObject({ documentStoreDocuments: 0, documentStoreBlobs: 1 });
    expect(result.skipped).toMatchObject({ documentStoreDocuments: 1, documentStoreBlobs: 1 });
    expect(result.warnings).toEqual([
      `Document store "Tide Tables ${counter}": 1 document(s) in the file were left out. The store here does not list them, and it keeps its documents in a folder, which an import does not write to. To bring in the file's store beside this one, import it again with "Import as duplicates".`,
    ]);
  });
});

describe('guards', () => {
  it('a store that is new gets all of its contents', async () => {
    await write('a.md', 'as exported');
    const file = await exported();
    const pilot = withNewStore(file);

    const result = await bringIn(file);

    expect(filesOf(pilot)).toEqual(['pilot.md']);
    expect(result.imported).toMatchObject({ documentStores: 1 });
  });

  it('a file with no contents for the store changes nothing', async () => {
    const file = await exported();
    await write('a.md', 'written since');
    const before = everythingOf();

    const result = await bringIn(file);

    expect(everythingOf()).toEqual(before);
    expect(result).toMatchObject({ success: true, warnings: [], imported: { documentStores: 0, documentStoreDocuments: 0 } });
  });

  it('what the file says of a document that is here leads to the one here', async () => {
    const [here, gone] = [await write('a.md', 'as exported'), await write('b.md', 'as exported')];
    const { data } = await exported();
    await remove('b.md');
    const idMaps = createIdMappingState();
    const [docA] = data.documents.filter((doc: any) => doc.relativePath === 'a.md');
    docA.linkId = 'the-link-elsewhere';

    await importDocumentStores(
      data.mountPoints, data.folders ?? [], data.documents, [], [], { conflictStrategy: 'skip' } as never, repos(), idMaps, [],
    );

    expect(idMaps.storedFiles.get('the-link-elsewhere')).toBe(here);
    expect(idMaps.storedFiles.get(gone)).toBe((await linkAt('b.md'))!.id);
  });

  it('Overwrite replaces what the store holds', async () => {
    await write('a.md', 'as exported');
    const file = await exported();
    await write('a.md', 'edited here since');
    await write('since.md', 'written since the export');

    const result = await bringIn(file, 'overwrite');

    expect(filesOf()).toEqual(['a.md']);
    expect(await textAt('a.md')).toBe('as exported');
    expect(result.imported).toMatchObject({ documentStores: 1, documentStoreDocuments: 1 });
  });

  it('Duplicate fills a copy and leaves the store alone', async () => {
    await write('a.md', 'as exported');
    const file = await exported();
    await write('a.md', 'edited here since');
    const before = everythingOf();

    const result = await bringIn(file, 'duplicate');

    const copy = (await repos().docMountPoints.findAll()).find((row) => row.name === `Tide Tables ${counter} (imported)`)!;
    expect(everythingOf()).toEqual(before);
    expect(await textAt('a.md', copy.id)).toBe('as exported');
    expect(result.imported).toMatchObject({ documentStores: 1, documentStoreDocuments: 1 });
  });
});

describe('a character that the import creates when its old vault was left behind', () => {
  const exportedCharacter = async (characterId: string): Promise<any> => assembleExportFromStream((async function* () {
    const selection = { type: 'characters', scope: 'selected', selectedIds: [characterId], includeMemories: false } as never;
    for await (const record of streamExportRecords(selection)) yield JSON.parse(JSON.stringify(record));
  })() as never);

  const linkSnapshotOf = (storeId: string) => index().prepare(
    `SELECT l.relativePath, f.sha256, l.allowEmbed, l.allowCharacterRead, l.allowCharacterWrite,
            l.createdAt, l.lastModified, l.updatedAt
       FROM doc_mount_file_links l JOIN doc_mount_files f ON f.id = l.fileId
      WHERE l.mountPointId = ? ORDER BY l.relativePath`,
  ).all(storeId);

  const storeSettingsOf = async (storeId: string) => {
    const row = (await repos().docMountPoints.findById(storeId))!;
    return {
      id: row.id,
      name: row.name,
      basePath: row.basePath,
      mountType: row.mountType,
      storeType: row.storeType,
      includePatterns: row.includePatterns,
      excludePatterns: row.excludePatterns,
      enabled: row.enabled,
    };
  };

  /** Create a character, export it, ruin its description, and delete it (leaving its vault behind). */
  async function deletedCharacterFixture(opts: { extraDoc?: { path: string; content: string }; avatar?: string } = {}) {
    const name = `Clara Vance ${counter}`;
    const created = await repos().characters.create({ name, description: 'As exported.' } as never);
    const leftoverVaultId = (await repos().characters.findByIdRaw(created.id))!.characterDocumentMountPointId!;
    if (opts.extraDoc) await write(opts.extraDoc.path, opts.extraDoc.content, leftoverVaultId);
    let exportedAvatarLinkId: string | null = null;
    if (opts.avatar) {
      exportedAvatarLinkId = await upload('photos/portrait.bin', opts.avatar, 'Portrait', leftoverVaultId);
      await repos().characters.update(created.id, { defaultImageId: exportedAvatarLinkId });
    }
    const file = await exportedCharacter(created.id);
    await repos().characters.update(created.id, { description: 'Ruined since the export.' });
    const deleted = await executeCascadeDelete(created.id, { deleteExclusiveChats: false, deleteExclusiveImages: false });
    expect(deleted.success).toBe(true);
    return { name, file, leftoverVaultId, exportedAvatarLinkId };
  }

  it('a character that was deleted comes back as the file has it', async () => {
    const { file, leftoverVaultId } = await deletedCharacterFixture();

    const result = await bringIn(file);

    expect(result.success).toBe(true);
    expect(result.warnings).toEqual([]);
    expect(result.imported.characters).toBe(1);
    const imported = (await repos().characters.findById(result.importedCharacterIds[0]))!;
    expect(imported.description).toBe('As exported.');
    expect(imported.characterDocumentMountPointId).toBeTruthy();
    expect(imported.characterDocumentMountPointId).not.toBe(leftoverVaultId);
  });

  it('the vault that was left behind is as it was', async () => {
    const { file, leftoverVaultId } = await deletedCharacterFixture();
    const linksBefore = linkSnapshotOf(leftoverVaultId);
    const settingsBefore = await storeSettingsOf(leftoverVaultId);

    await bringIn(file);

    expect(linkSnapshotOf(leftoverVaultId)).toEqual(linksBefore);
    expect(await storeSettingsOf(leftoverVaultId)).toEqual(settingsBefore);
  });

  it('the new vault has every file of the export', async () => {
    const { file, leftoverVaultId } = await deletedCharacterFixture({ extraDoc: { path: 'Notes/log.md', content: 'First watch.' } });
    const storesBefore = (await repos().docMountPoints.findAll()).length;

    const result = await bringIn(file);

    const imported = (await repos().characters.findById(result.importedCharacterIds[0]))!;
    const newVaultId = imported.characterDocumentMountPointId!;
    expect(newVaultId).not.toBe(leftoverVaultId);
    const expectedPaths = [
      ...(file.data.documents ?? []).map((doc: any) => doc.relativePath),
      ...(file.data.blobs ?? []).map((blob: any) => blob.relativePath),
    ].sort();
    expect(filesOf(newVaultId)).toEqual(expectedPaths);
    expect(await textAt('Notes/log.md', newVaultId)).toBe('First watch.');
    expect((await repos().docMountPoints.findAll()).length).toBe(storesBefore + 1);
  });

  it('a second import with Skip adds nothing', async () => {
    const { file, leftoverVaultId } = await deletedCharacterFixture();
    const first = await bringIn(file);
    const imported = (await repos().characters.findById(first.importedCharacterIds[0]))!;
    const newVaultId = imported.characterDocumentMountPointId!;
    const leftoverBefore = everythingOf(leftoverVaultId);
    const newVaultBefore = everythingOf(newVaultId);
    const storesBefore = (await repos().docMountPoints.findAll()).length;

    const second = await bringIn(file);

    expect(second.warnings).toEqual([]);
    expect(second.imported.characters).toBe(0);
    expect(second.skipped.characters).toBe(1);
    expect(everythingOf(leftoverVaultId)).toEqual(leftoverBefore);
    expect(everythingOf(newVaultId)).toEqual(newVaultBefore);
    expect((await repos().docMountPoints.findAll()).length).toBe(storesBefore);
  });

  it('guard: a character that is here keeps its vault', async () => {
    const name = `Clara Vance ${counter}`;
    const created = await repos().characters.create({ name, description: 'As exported.' } as never);
    const vaultId = (await repos().characters.findByIdRaw(created.id))!.characterDocumentMountPointId!;
    const file = await exportedCharacter(created.id);
    await repos().characters.update(created.id, { description: 'Edited here since.' });
    const before = everythingOf(vaultId);

    const result = await bringIn(file);

    expect(result.warnings).toEqual([]);
    expect(result.imported.characters).toBe(0);
    expect(result.skipped.characters).toBe(1);
    expect((await repos().characters.findById(created.id))!.description).toBe('Edited here since.');
    expect(everythingOf(vaultId)).toEqual(before);
  });

  it('guard: Overwrite of a deleted character\'s file replaces and reuses the leftover vault', async () => {
    const { file, leftoverVaultId } = await deletedCharacterFixture();
    const storesBefore = (await repos().docMountPoints.findAll()).length;

    const result = await bringIn(file, 'overwrite');

    expect(result.success).toBe(true);
    expect(result.warnings).toEqual([]);
    expect(result.imported.characters).toBe(1);
    const imported = (await repos().characters.findById(result.importedCharacterIds[0]))!;
    expect(imported.description).toBe('As exported.');
    expect(imported.characterDocumentMountPointId).toBe(leftoverVaultId);
    expect((await repos().docMountPoints.findAll()).length).toBe(storesBefore);
  });

  it('a file that lists the vault twice still makes one new store', async () => {
    const { file } = await deletedCharacterFixture();
    const data = file.data as unknown as { mountPoints: unknown[] };
    data.mountPoints = [...data.mountPoints, ...data.mountPoints];
    const storesBefore = (await repos().docMountPoints.findAll()).length;

    const result = await bringIn(file);

    expect(result.imported.characters).toBe(1);
    // The leftover vault, and the one new vault of the character: the scaffold is gone.
    expect((await repos().docMountPoints.findAll()).length).toBe(storesBefore + 1);
  });

  it('a picture of the character follows it to the new vault', async () => {
    const { file, leftoverVaultId } = await deletedCharacterFixture({ avatar: 'portrait bytes' });

    const result = await bringIn(file);

    const imported = (await repos().characters.findById(result.importedCharacterIds[0]))!;
    const newVaultId = imported.characterDocumentMountPointId!;
    expect(newVaultId).not.toBe(leftoverVaultId);
    expect(imported.defaultImageId).toBeTruthy();
    const avatarLink = await repos().docMountFileLinks.findById(imported.defaultImageId!);
    expect(avatarLink?.mountPointId).toBe(newVaultId);
    expect((await repos().docMountBlobs.readDataByFileId(avatarLink!.fileId))?.toString()).toBe('portrait bytes');
  });

  it('a file that lists a store twice with missing hard-linked documents gives no false warning', async () => {
    const first = await write('a.md', 'the one text');
    const second = await write('b.md', 'the one text');
    await repos().docMountFileLinks.bindLinkGroup(first, second);
    const file = await exported();
    await remove('a.md');
    await remove('b.md');
    file.data.mountPoints.push({ ...file.data.mountPoints[0] });
    file.data.documents.push(
      ...file.data.documents.map((doc: any) => ({ ...doc, linkId: crypto.randomUUID() })),
    );

    const result = await bringIn(file);

    expect(result.warnings).toEqual([]);
    const [linkA, linkB] = [await linkAt('a.md'), await linkAt('b.md')];
    expect(linkA?.linkGroupId).toBeTruthy();
    expect(linkB?.linkGroupId).toBe(linkA?.linkGroupId);
  });
});
