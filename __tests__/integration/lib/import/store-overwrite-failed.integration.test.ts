/**
 * An import that overwrites a document store kept in the database builds the
 * file's contents beside it and swaps them in at the end (refactor 5.1, S11.P8,
 * L205). It used to empty the store first, so a write that failed, or a server
 * that stopped, left neither the old contents nor all of the new.
 *
 * A real instance. A refusal is made with a trigger, so that the real error path
 * is taken. When contents may be replaced at all is in
 * `store-overwrite-kinds.integration.test.ts`.
 */

import '../../../helpers/real-instance-mocks';

// Nothing here is embedded, and the pass it starts would outlive the suite.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({ enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0) }));

import { sqliteError } from '../../../helpers/sqlite-fault';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { readInstanceSettingTextSync, writeInstanceSettingTextSync } from '@/lib/instance-settings/raw-sync';
import { deleteStoreCascade } from '@/lib/mount-index/delete-store-cascade';
import { getChunksForMountPoints } from '@/lib/mount-index/mount-chunk-cache';
import { beginStoreBuild } from '@/lib/mount-index/store-builds';
import { deleteStore } from '@/lib/mount-index/store-admin';
import { guardStoreWriteById } from '@/lib/mount-index/store-write-guard';
import { SERVER_STARTUP_PHASES } from '@/lib/startup/phases/server';
import { getRepositories } from '@/lib/repositories/factory';
import { sha256OfBuffer, sha256OfString } from '@/lib/utils/sha256';

let instance: RealInstance;
let shelf: string;
let counter = 0;

const repos = () => getRepositories();
const index = () => getRawMountIndexDatabase()!;
const options = { conflictStrategy: 'overwrite', includeMemories: false, includeRelatedEntities: false } as never;

const exportOf = async (type: string, ids: string[]): Promise<any> => assembleExportFromStream((async function* () {
  const selection = { type, scope: 'selected', selectedIds: ids, includeMemories: false } as never;
  for await (const record of streamExportRecords(selection)) yield JSON.parse(JSON.stringify(record));
})() as never);
const importOver = (file: any) => executeImport(SINGLE_USER_ID, file, options);

const newStore = async (name: string, over: object = {}) => (await repos().docMountPoints.create({
  name, basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [], enabled: true,
  lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
  fileCount: 0, chunkCount: 0, totalSizeBytes: 0, ...over,
} as never)).id;
const write = async (mountPointId: string, relativePath: string, content: string) => (await repos().docMountFileLinks.linkDocumentContent({
  mountPointId, relativePath, fileName: relativePath.split('/').pop()!, folderId: null, fileType: 'markdown', content,
  contentSha256: sha256OfString(content), plainTextLength: content.length, fileSizeBytes: Buffer.byteLength(content),
})).link.id;
const upload = (mountPointId: string, relativePath: string, text: string, description = '') => {
  const data = Buffer.from(text);
  return repos().docMountBlobs.create({
    mountPointId, relativePath, originalFileName: relativePath.split('/').pop()!, originalMimeType: 'application/octet-stream',
    storedMimeType: 'application/octet-stream', sha256: sha256OfBuffer(data), description, data, normalizeImages: false,
  });
};
const linkAt = (relativePath: string, store = shelf) => repos().docMountFileLinks.findByMountPointAndPath(store, relativePath);
const textAt = async (relativePath: string, store = shelf) =>
  (await repos().docMountDocuments.findByMountPointAndPath(store, relativePath))?.content;
const pathsOf = async (store = shelf) => (await repos().docMountFileLinks.findByMountPointId(store)).map((link) => link.relativePath).sort();
const storeIds = () => (index().prepare('SELECT id FROM doc_mount_points ORDER BY id').all() as { id: string }[]).map((row) => row.id);

/** Every row that belongs to a store, and the store's own. */
const everythingOf = (store = shelf) => {
  const of = (sql: string) => index().prepare(sql).all(store);
  const links = '(SELECT id FROM doc_mount_file_links WHERE mountPointId = ?)';
  return {
    store: of('SELECT * FROM doc_mount_points WHERE id = ?'),
    links: of('SELECT * FROM doc_mount_file_links WHERE mountPointId = ? ORDER BY id'),
    folders: of('SELECT * FROM doc_mount_folders WHERE mountPointId = ? ORDER BY id'),
    chunks: of('SELECT * FROM doc_mount_chunks WHERE mountPointId = ? ORDER BY id'),
    meta: of(`SELECT * FROM doc_mount_link_meta WHERE linkId IN ${links} ORDER BY linkId`),
    subjects: of(`SELECT * FROM doc_mount_link_subjects WHERE linkId IN ${links} ORDER BY linkId, subjectId`),
    documents: of(`SELECT * FROM doc_mount_documents WHERE fileId IN (SELECT fileId FROM doc_mount_file_links WHERE mountPointId = ?) ORDER BY id`),
  };
};

/** Make each statement that `when` describes fail, for as long as `work` runs. */
async function refusing<T>(when: string, work: () => Promise<T>): Promise<T> {
  index().exec(`CREATE TEMP TRIGGER refuse_it BEFORE ${when} BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END`);
  try {
    return await work();
  } finally {
    index().exec('DROP TRIGGER refuse_it');
  }
}

/** Do `act` once, just before the import writes the file at `relativePath`. */
function justBeforeWriting(relativePath: string, act: () => Promise<void>): void {
  const links = repos().docMountFileLinks;
  const real = links.linkDocumentContent.bind(links) as (input: any) => Promise<any>;
  let done = false;
  jest.spyOn(links, 'linkDocumentContent').mockImplementation((async (input: any) => {
    if (!done && input.relativePath === relativePath) {
      done = true;
      await act();
    }
    return real(input);
  }) as never);
}

/** What the next start does about work that a stop cut off. */
async function startAgain(): Promise<void> {
  const phase = SERVER_STARTUP_PHASES.find(({ id }) => id === 'settle-interrupted-store-work')!;
  await phase.run({} as never);
}

/** All that is said of a store that the file says was frozen: an import freezes none that is here. */
const KEPT_OPEN = [expect.stringMatching(/was frozen where it was exported\. An import does not freeze a store/)];

/** The file: the store as it was, with other settings. Since then its documents have changed. */
async function exportThenChange(): Promise<any> {
  const file = await exportOf('document-stores', [shelf]);
  Object.assign(file.data.mountPoints[0], { name: `Charts ${counter}`, includePatterns: ['*.md'], excludePatterns: ['drafts'], enabled: false });
  await write(shelf, 'a.md', 'a, as it is now');
  await write(shelf, 'Lore/b.md', 'b, as it is now');
  await write(shelf, 'Since/new.md', 'written since the export');
  await repos().docMountChunks.replaceForLink((await linkAt('a.md'))!.id, shelf, [{ chunkIndex: 0, content: 'a, as it is now', tokenCount: 4, headingContext: null }]);
  return file;
}

beforeAll(async () => { instance = await startRealInstance('store-overwrite-failed', { template: true }); }, 240_000);
afterAll(async () => { await instance?.stop(); });

beforeEach(async () => {
  counter += 1;
  shelf = await newStore(`Shelf ${counter}`);
  await write(shelf, 'a.md', 'a, as exported');
  await write(shelf, 'Lore/b.md', 'b, as exported');
  const { linkId } = await upload(shelf, 'Lore/reef.bin', 'soundings', 'By the keeper');
  await repos().docMountLinkMeta.upsertLinkMeta(linkId, { meta: { category: 'DOCUMENT', source: 'UPLOADED' }, subjectIds: [crypto.randomUUID()] } as never);
});

afterEach(() => { jest.restoreAllMocks(); });

/** Import `file`, and hold that it changed nothing and left nothing behind. */
async function expectKept(file: any, why: RegExp, during: (work: () => Promise<any>) => Promise<any> = (work) => work()) {
  const before = { everything: everythingOf(), stores: storeIds() };

  const result = await during(() => importOver(file));

  expect(everythingOf()).toEqual(before.everything);
  expect(storeIds()).toEqual(before.stores);
  expect(result.warnings).toEqual([expect.stringMatching(why)]);
  expect(result.imported).toMatchObject({
    documentStores: 0, documentStoreFolders: 0, documentStoreDocuments: 0, documentStoreBlobs: 0, documentStoreLinkMeta: 0,
  });
  return result;
}

describe('an overwrite that fails leaves the store as it was, settings included', () => {
  it.each([
    ['the second document', "INSERT ON main.doc_mount_file_links WHEN NEW.relativePath = 'Lore/b.md'"],
    ['a folder', "INSERT ON main.doc_mount_folders WHEN NEW.path = 'Lore'"],
    ['an upload', "INSERT ON main.doc_mount_file_links WHEN NEW.relativePath = 'Lore/reef.bin'"],
    ['the details of an upload', 'INSERT ON main.doc_mount_link_meta'],
    ['a document in the swap', 'UPDATE OF mountPointId ON main.doc_mount_file_links'],
    ['the settings in the swap', 'UPDATE OF excludePatterns ON main.doc_mount_points'],
  ])('when %s cannot be written', async (_what, when) => {
    const file = await exportThenChange();
    await expectKept(file, new RegExp(`"Shelf ${counter}" .*was left as it was.*disk I/O error`), (work) => refusing(when, work));
  });

  it('when another store took its new name meanwhile', async () => {
    const file = await exportThenChange();
    justBeforeWriting('Lore/b.md', async () => { await repos().docMountPoints.update(other, { name: `Charts ${counter}` }); });
    const other = await newStore(`Other ${counter}`);
    await expectKept(file, new RegExp(`"Shelf ${counter}" .*was left as it was.*already exists`));
  });

  it.each([
    ['holds no text', (file: any) => { file.data.documents[1].content = undefined; }],
    ['lacks its kind', (file: any) => { file.data.documents[1].fileType = undefined; }],
    ['holds no bytes', (file: any) => { file.data.blobs[0].dataBase64 = undefined; }],
  ])('when a record of the file %s, and says so in plain words', async (_what, damage) => {
    const file = await exportThenChange();
    damage(file);
    const { warnings } = await expectKept(file, new RegExp(`"Shelf ${counter}" .*was left as it was.*the record is damaged or incomplete in the file`));
    expect(warnings[0]).not.toMatch(/argument|constraint|NULL|undefined/);
  });

  it.each([2, 3])('when the store cannot be read again at the list of it that is number %i', async (failing) => {
    const file = await exportOf('document-stores', [shelf, shelf, shelf]);
    await write(shelf, 'Since/new.md', 'written since the export');
    const points = repos().docMountPoints;
    const real = points.findById.bind(points);
    let reads = 0;
    jest.spyOn(points, 'findById').mockImplementation(async (id: string) => {
      if (id === shelf && ++reads === failing) throw sqliteError('SQLITE_IOERR');
      return real(id);
    });
    await expectKept(file, new RegExp(`"Shelf ${counter}" was left as it was.*disk I/O error`));
    expect(readInstanceSettingTextSync('store_builds_v1')).toBe('[]');
  });

  it('when the store to build in cannot be made', async () => {
    const file = await exportThenChange();
    await expectKept(file, new RegExp(`"Shelf ${counter}" .*was left as it was.*disk I/O error`), (work) => refusing('INSERT ON main.doc_mount_points', work));
    expect(readInstanceSettingTextSync('store_builds_v1')).toBe('[]');
  });

  it('and the other stores in the file are overwritten all the same', async () => {
    const second = await newStore(`Second ${counter}`);
    await write(second, 'c.md', 'c, as exported');
    const file = await exportOf('document-stores', [shelf, second]);
    await write(second, 'c.md', 'c, as it is now');
    await write(shelf, 'a.md', 'a, as it is now');

    const result = await refusing("INSERT ON main.doc_mount_file_links WHEN NEW.relativePath = 'Lore/b.md'", () => importOver(file));

    expect([await textAt('a.md'), await textAt('c.md', second)]).toEqual(['a, as it is now', 'c, as exported']);
    expect(result.imported).toMatchObject({ documentStores: 1, documentStoreDocuments: 1 });
  });
});

describe('an overwrite is refused', () => {
  it('and the settings stay too when the file lists the store again as a folder', async () => {
    const file = await exportThenChange();
    file.data.mountPoints.push({ ...file.data.mountPoints[0], mountType: 'filesystem', basePath: '/nowhere' });
    index().prepare("UPDATE doc_mount_points SET scanStatus = 'scanning' WHERE id = ?").run(shelf);
    await expectKept(file, new RegExp(`"Shelf ${counter}" .*is being scanned`));
  });

  it.each([
    ['scanStatus', 'scanning', 'is being scanned'],
    ['conversionStatus', 'deconverting', 'is being converted'],
  ])('while the store has %s %s', async (column, status, said) => {
    const file = await exportThenChange();
    index().prepare(`UPDATE doc_mount_points SET ${column} = ? WHERE id = ?`).run(status, shelf);
    await expectKept(file, new RegExp(`"Shelf ${counter}" .*${said}`));
  });

  it.each([
    ['conversion', 'is being converted', { conversionStatus: 'deconverting' }, () => repos().docMountPoints.beginConversion(shelf, 'deconverting')],
    ['scan', 'is being scanned', { scanStatus: 'scanning' }, () => repos().docMountPoints.beginScan(shelf)],
  ])('when a %s took the store while the new contents were built', async (_what, said, held, take) => {
    const file = await exportThenChange();
    justBeforeWriting('Lore/b.md', async () => { expect(await take()).toBe(true); });

    const result = await importOver(file);

    expect(result.warnings).toEqual([expect.stringContaining(said)]);
    expect(await repos().docMountPoints.findById(shelf)).toMatchObject({ name: `Shelf ${counter}`, enabled: true, ...held });
    expect(await textAt('Since/new.md')).toBe('written since the export');
  });

  it('when somebody wrote in the store while the new contents were built', async () => {
    const file = await exportThenChange();
    justBeforeWriting('Lore/b.md', async () => { await write(shelf, 'a.md', 'typed while the import ran'); });

    const result = await importOver(file);

    expect(result.warnings).toEqual([expect.stringMatching(/was changed while the import ran/)]);
    expect(await textAt('a.md')).toBe('typed while the import ran');
    expect(await textAt('Since/new.md')).toBe('written since the export');
    expect((await repos().docMountPoints.findById(shelf))!.name).toBe(`Shelf ${counter}`);
  });

  it.each([
    ['renamed', { name: 'Renamed by hand' }],
    ['given other patterns', { excludePatterns: ['private'] }],
  ])('when somebody had it %s while the new contents were built', async (_what, change) => {
    const file = await exportThenChange();
    file.data.mountPoints[0].enabled = true;
    const wanted = 'name' in change ? { name: `${change.name} ${counter}` } : change;
    justBeforeWriting('Lore/b.md', async () => { await repos().docMountPoints.update(shelf, wanted); });

    const result = await importOver(file);

    expect(result.warnings).toEqual([expect.stringMatching(/was changed while the import ran/)]);
    expect(await repos().docMountPoints.findById(shelf)).toMatchObject(wanted);
    expect(await textAt('Since/new.md')).toBe('written since the export');
  });

  it('when somebody froze it while the new contents were built', async () => {
    const file = await exportThenChange();
    justBeforeWriting('Lore/b.md', async () => { await repos().docMountPoints.update(shelf, { enabled: false }); });
    expect((await importOver(file)).warnings).toEqual([expect.stringMatching(/is frozen, so it was left as it is/)]);
    expect(await repos().docMountPoints.findById(shelf)).toMatchObject({ enabled: false });
    expect(await textAt('Since/new.md')).toBe('written since the export');
  });

  it('but not because its files were chunked meanwhile', async () => {
    const file = await exportThenChange();
    const { id } = (await linkAt('a.md'))!;
    justBeforeWriting('Lore/b.md', async () => {
      await repos().docMountChunks.replaceForLink(id, shelf, [{ chunkIndex: 0, content: 'a', tokenCount: 1, headingContext: null }]);
    });
    expect((await importOver(file)).warnings).toEqual(KEPT_OPEN);
  });
});

describe('a server that stops', () => {
  it('before the swap leaves the store as it was, and the next start takes the half-built one out', async () => {
    const file = await exportThenChange();
    const before = { everything: everythingOf(), stores: storeIds() };
    // The import never gets any further.
    await new Promise<void>((stopped) => {
      justBeforeWriting('Lore/b.md', () => new Promise(() => stopped()));
      void importOver(file);
    });
    expect(everythingOf()).toEqual(before.everything);

    await startAgain();

    expect(storeIds()).toEqual(before.stores);
    expect(everythingOf()).toEqual(before.everything);
    expect(readInstanceSettingTextSync('store_builds_v1')).toBe('[]');
  });

  it('after the swap loses nothing to the next start', async () => {
    const file = await exportThenChange();
    let listed: string | null = null;
    justBeforeWriting('Lore/b.md', async () => { listed = readInstanceSettingTextSync('store_builds_v1'); });
    await importOver(file);
    const before = { everything: everythingOf(), stores: storeIds() };
    expect(JSON.parse(listed!)).toHaveLength(1);
    writeInstanceSettingTextSync('store_builds_v1', listed!);

    await startAgain();

    expect({ everything: everythingOf(), stores: storeIds() }).toEqual(before);
    expect(readInstanceSettingTextSync('store_builds_v1')).toBe('[]');
  });

  it('and a store on the list that somebody uses is kept', async () => {
    const [on, renamed] = [await beginStoreBuild(`On ${counter}`), await beginStoreBuild(`Renamed ${counter}`)];
    await write(on, 'mine.md', 'mine');
    await repos().docMountPoints.update(on, { enabled: true });
    await repos().docMountPoints.update(renamed, { name: `Mine ${counter}` });

    await startAgain();

    expect(storeIds()).toEqual(expect.arrayContaining([on, renamed, shelf]));
    expect(await textAt('mine.md', on)).toBe('mine');
  });
});

describe('the store that is being built', () => {
  it('is switched off, and nobody can convert, scan or delete it', async () => {
    const file = await exportThenChange();
    const stores = storeIds();
    let checked = false;
    justBeforeWriting('Lore/b.md', async () => {
      const [built] = storeIds().filter((id) => !stores.includes(id));
      expect(await repos().docMountPoints.findById(built)).toMatchObject({ enabled: false, mountType: 'database' });
      expect(await repos().docMountPoints.beginScan(built)).toBe(false);
      expect(await repos().docMountPoints.beginConversion(built, 'deconverting')).toBe(false);
      expect(() => deleteStoreCascade(built, { refuseWhileBusy: true })).toThrow('conversion is in progress');
      await expect(guardStoreWriteById(built, 'write', { door: 'test', relativePath: 'x.md' })).rejects.toMatchObject({ code: 'CONFLICT' });
      checked = true;
    });
    expect((await importOver(file)).warnings).toEqual(KEPT_OPEN);
    expect(checked).toBe(true);
  });
});

describe('a good overwrite', () => {
  it('leaves only what the file holds, under the same store id, and no other store', async () => {
    const file = await exportThenChange();
    await write(shelf, 'Since/own.md', `in no other store ${counter}`);
    const stores = storeIds();
    const old = (await repos().docMountFileLinks.findByMountPointId(shelf)).map((link) => link.id);

    const [chunk] = await repos().docMountChunks.findByLinkId((await linkAt('a.md'))!.id);
    await repos().docMountChunks.updateEmbedding(chunk.id, new Float32Array([1, 0]));
    // A search has the store's chunks in memory.
    expect(await getChunksForMountPoints([shelf])).toHaveLength(1);

    const result = await importOver(file);

    expect(result.warnings).toEqual(KEPT_OPEN);
    expect(await getChunksForMountPoints([shelf])).toEqual([]);
    expect(await pathsOf()).toEqual(['Lore/b.md', 'Lore/reef.bin', 'a.md']);
    expect([await textAt('a.md'), await textAt('Lore/b.md')]).toEqual(['a, as exported', 'b, as exported']);
    const { store: [row], folders, links, chunks } = everythingOf() as Record<string, any[]>;
    expect(row).toMatchObject({
      name: `Charts ${counter}`, formerNames: JSON.stringify([`Shelf ${counter}`]), excludePatterns: '["drafts"]', enabled: 1,
      conversionStatus: 'idle', scanStatus: 'idle', fileCount: 3,
    });
    expect(folders.map((folder) => folder.path)).toEqual(['Lore']);
    expect(links.map((link) => link.folderId).filter(Boolean)).toEqual([folders[0].id, folders[0].id]);
    // The old files are gone, their chunks with them: nothing answers a search for them.
    expect(links.filter((link) => old.includes(link.id))).toEqual([]);
    expect(chunks).toEqual([]);
    expect(index().prepare(`SELECT id FROM doc_mount_chunks WHERE linkId IN (${old.map(() => '?').join()})`).all(...old)).toEqual([]);
    expect(index().prepare('SELECT 1 FROM doc_mount_documents WHERE content = ?').get(`in no other store ${counter}`)).toBeUndefined();
    expect(storeIds()).toEqual(stores);
    expect(result.imported).toMatchObject({ documentStores: 1, documentStoreFolders: 1, documentStoreDocuments: 2, documentStoreBlobs: 1, documentStoreLinkMeta: 1 });
  });

  it('files the details of its uploads on the new files, and keeps what points at the store', async () => {
    const project = await repos().projects.create({ name: `Atlas of Tides ${counter}`, allowAnyCharacter: true } as never);
    const [linked, alsoLinked] = [crypto.randomUUID(), project.id];
    await repos().projectDocMountLinks.link(linked, shelf);
    const chatId = crypto.randomUUID();
    await repos().chatDocuments.openDocument(chatId, { filePath: 'a.md', scope: 'document_store', mountPoint: shelf, displayTitle: 'a.md' });
    const opened = getRawDatabase()!.prepare('SELECT * FROM chat_documents WHERE chatId = ?').all(chatId);
    const file = await exportThenChange();
    file.data.projectLinks = [{ projectId: project.id, mountPointId: shelf }];
    file.data.projects = [JSON.parse(JSON.stringify(await repos().projects.findById(project.id)))];

    await importOver(file);

    const reef = (await linkAt('Lore/reef.bin'))!;
    expect(reef.description).toBe('By the keeper');
    expect((await repos().docMountLinkMeta.findByLinkIds([reef.id])).get(reef.id)).toMatchObject({ category: 'DOCUMENT', source: 'UPLOADED' });
    const projectIds = (await repos().projectDocMountLinks.findAll()).filter((link) => link.mountPointId === shelf).map((link) => link.projectId);
    expect(projectIds.sort()).toEqual([linked, alsoLinked].sort());
    expect(getRawDatabase()!.prepare('SELECT * FROM chat_documents WHERE chatId = ?').all(chatId)).toEqual(opened);
  });

  it('leaves a hard link in another store its bytes, and one that fails leaves the two linked', async () => {
    const second = await newStore(`Second ${counter}`);
    const copy = (await upload(second, 'copy.bin', 'soundings', 'Its own caption')).linkId;
    await repos().docMountFileLinks.bindLinkGroup((await linkAt('Lore/reef.bin'))!.id, copy);
    const file = await exportThenChange();
    const before = everythingOf(second);

    await refusing("INSERT ON main.doc_mount_file_links WHEN NEW.relativePath = 'Lore/reef.bin'", () => importOver(file));
    expect(everythingOf(second)).toEqual(before);
    expect((await linkAt('Lore/reef.bin'))!.linkGroupId).toBe((await linkAt('copy.bin', second))!.linkGroupId);

    await importOver(file);
    const kept = (await linkAt('copy.bin', second))!;
    expect(kept).toMatchObject({ id: copy, description: 'Its own caption', linkGroupId: null });
    expect((await repos().docMountBlobs.readDataByFileId(kept.fileId))?.toString()).toBe('soundings');
  });

  it('makes the hard links of the file again, also with a store that is new here', async () => {
    const second = await newStore(`Second ${counter}`);
    const copy = await write(second, 'copy.md', 'a, as exported');
    await repos().docMountFileLinks.bindLinkGroup((await linkAt('a.md'))!.id, copy);
    const file = await exportOf('document-stores', [shelf, second]);
    deleteStoreCascade(second);

    expect((await importOver(file)).warnings).toEqual([]);

    const group = (await linkAt('a.md'))!.linkGroupId;
    expect(group).toEqual(expect.any(String));
    expect((await linkAt('copy.md', second))!.linkGroupId).toBe(group);
  });

  it('builds a store that the file lists twice once, and a path that both lists hold as the later has it', async () => {
    const file = await exportOf('document-stores', [shelf, shelf]);
    expect(file.data.mountPoints).toHaveLength(2);
    file.data.mountPoints.forEach((store: any, i: number) => Object.assign(store, { name: `Charts ${counter}`, excludePatterns: [`list-${i}`] }));
    const second = file.data.documents.filter((doc: any) => doc.relativePath === 'a.md')[1];
    Object.assign(second, { content: 'a, from the later list', contentSha256: sha256OfString('a, from the later list') });
    await write(shelf, 'Since/new.md', 'written since the export');

    const result = await importOver(file);

    expect(result.warnings).toEqual([]);
    expect(await pathsOf()).toEqual(['Lore/b.md', 'Lore/reef.bin', 'a.md']);
    expect(await textAt('a.md')).toBe('a, from the later list');
    expect(await repos().docMountPoints.findById(shelf)).toMatchObject({ name: `Charts ${counter}`, excludePatterns: ['list-1'] });
    expect(result.imported).toMatchObject({ documentStores: 1, documentStoreFolders: 1, documentStoreDocuments: 2, documentStoreBlobs: 1, documentStoreLinkMeta: 1 });
    expect(readInstanceSettingTextSync('store_builds_v1')).toBe('[]');
  });

  it('is not emptied when the file lists the store a second time as a folder', async () => {
    const file = await exportThenChange();
    file.data.mountPoints.push({ ...file.data.mountPoints[0], mountType: 'filesystem', basePath: '/nowhere' });
    await importOver(file);
    expect(await pathsOf()).toEqual(['Lore/b.md', 'Lore/reef.bin', 'a.md']);
  });

  it('says nothing of kept documents when the file lists the store as a folder first', async () => {
    const file = await exportThenChange();
    file.data.mountPoints.unshift({ ...file.data.mountPoints[0], mountType: 'filesystem', basePath: '/nowhere' });
    const result = await importOver(file);
    expect(result.warnings).toEqual(KEPT_OPEN);
    expect(await pathsOf()).toEqual(['Lore/b.md', 'Lore/reef.bin', 'a.md']);
    expect(result.imported.documentStores).toBe(1);
  });

  it('is not undone by a second list of the store that is damaged, which is told in plain words', async () => {
    const file = await exportThenChange();
    file.data.mountPoints.push({ ...file.data.mountPoints[0], name: undefined });
    const result = await importOver(file);
    expect(result.warnings).toEqual([`Failed to import mount point "Shelf ${counter}": the record is damaged or incomplete in the file`, ...KEPT_OPEN]);
    expect(await textAt('a.md')).toBe('a, as exported');
  });

  it('leaves no project or group linked to the store it was built in', async () => {
    const file = await exportThenChange();
    const stores = storeIds();
    let built = '';
    justBeforeWriting('Lore/b.md', async () => {
      [built] = storeIds().filter((id) => !stores.includes(id));
      await repos().projectDocMountLinks.link(crypto.randomUUID(), built);
      await repos().groupDocMountLinks.link(crypto.randomUUID(), built);
    });
    expect((await importOver(file)).warnings).toEqual(KEPT_OPEN);
    for (const table of ['project_doc_mount_links', 'group_doc_mount_links']) {
      expect(index().prepare(`SELECT * FROM ${table} WHERE mountPointId = ?`).all(built)).toEqual([]);
    }
  });

  it('overwrites a store with one that is empty', async () => {
    const file = await exportOf('document-stores', [shelf]);
    Object.assign(file.data, { folders: [], documents: [], blobs: [], linkMeta: [] });
    expect((await importOver(file)).warnings).toEqual([]);
    expect(everythingOf()).toMatchObject({ links: [], folders: [], store: [{ fileCount: 0 }] });
  });

  it('leaves out a file whose path cannot be stored, and replaces the rest', async () => {
    const file = await exportThenChange();
    file.data.documents.push({ ...file.data.documents[0], relativePath: '../outside.md', linkId: null, fileId: null });
    const result = await importOver(file);
    expect(result.warnings).toEqual([expect.stringContaining('../outside.md'), ...KEPT_OPEN]);
    expect(await pathsOf()).toEqual(['Lore/b.md', 'Lore/reef.bin', 'a.md']);
  });
});

describe('the vault of a character', () => {
  const portraitOf = async (id: string) => (await repos().characters.findByIdRaw(id))!.defaultImageId!;
  /** A character whose portrait is in its vault, exported, with a file written there since. */
  async function withPortrait(name: string) {
    const { id } = await repos().characters.create({ name, description: 'As exported.' } as never);
    const vault = (await repos().characters.findByIdRaw(id))!.characterDocumentMountPointId!;
    const portrait = (await upload(vault, 'photos/portrait.bin', `the face of ${name}`)).linkId;
    await repos().characters.update(id, { defaultImageId: portrait });
    await write(vault, 'Wardrobe/Coat.md', `---\nid: ${crypto.randomUUID()}\ntitle: Coat\ntypes: [top]\nimageFileId: ${portrait}\n---\nA long coat.\n`);
    await write(vault, 'Atlas/Lighthouse.md', `---\nid: ${crypto.randomUUID()}\nname: Lighthouse\nimageFileId: ${portrait}\n---\nA tall one.\n`);
    const file = await exportOf('characters', [id]);
    await write(vault, 'Knowledge/since.md', 'written since the export');
    return { id, vault, portrait, file };
  }

  it('is replaced under its own id, and the portrait and the pictures of its items follow', async () => {
    const made = await withPortrait(`Wilhelmina Stroud ${counter}`);
    const result = await importOver(made.file);
    expect(result.warnings).toEqual([]);
    expect((await repos().characters.findByIdRaw(made.id))!.characterDocumentMountPointId).toBe(made.vault);
    expect(await textAt('Knowledge/since.md', made.vault)).toBeUndefined();
    const portrait = await portraitOf(made.id);
    expect(portrait).not.toBe(made.portrait);
    expect((await linkAt('photos/portrait.bin', made.vault))!.id).toBe(portrait);
    expect(await textAt('Wardrobe/Coat.md', made.vault)).toContain(portrait);
    expect(await textAt('Atlas/Lighthouse.md', made.vault)).toContain(portrait);
  });

  it('keeps every file when it cannot be replaced, and the character its portrait', async () => {
    const made = await withPortrait(`Ambrose Pell ${counter}`);
    const files = everythingOf(made.vault).links;
    const result = await refusing(
      "INSERT ON main.doc_mount_file_links WHEN NEW.relativePath = 'photos/portrait.bin'", () => importOver(made.file),
    );
    expect(everythingOf(made.vault).links).toEqual(files);
    expect((await repos().characters.findByIdRaw(made.id))!.characterDocumentMountPointId).toBe(made.vault);
    expect(await portraitOf(made.id)).toBe(made.portrait);
    expect(result.warnings).toContainEqual(expect.stringMatching(/Character Vault" in the file\) was left as it was/));
  });

  it('that two characters share is replaced once, and both can be read', async () => {
    const made = await withPortrait(`Leopold Marsh ${counter}`);
    const other = (await repos().characters.create({ name: `Isolde Marsh ${counter}`, description: 'His sister.' } as never)).id;
    getRawDatabase()!.prepare('UPDATE characters SET characterDocumentMountPointId = ? WHERE id = ?').run(made.vault, other);
    const file = await exportOf('characters', [made.id, other]);
    expect(file.data.mountPoints.map((store: any) => store.id)).toEqual([made.vault, made.vault]);

    const result = await importOver(file);

    expect(result.warnings).toEqual([]);
    expect(await pathsOf(made.vault)).toEqual(expect.arrayContaining(['Atlas/Lighthouse.md', 'Knowledge/since.md', 'Wardrobe/Coat.md', 'photos/portrait.bin']));
    for (const id of [made.id, other]) {
      expect((await repos().characters.findByIdRaw(id))!.characterDocumentMountPointId).toBe(made.vault);
      expect((await repos().characters.findById(id))?.description).toEqual(expect.any(String));
    }
  });

  it('stays the character\'s, whole, when the store to build in cannot be made', async () => {
    const made = await withPortrait(`Cassius Thorne ${counter}`);
    const files = everythingOf(made.vault).links;
    const { name } = (await repos().docMountPoints.findById(made.vault))!;

    const result = await refusing("INSERT ON main.doc_mount_points WHEN NEW.name LIKE '%(being imported,%'", () => importOver(made.file));

    expect((await repos().characters.findByIdRaw(made.id))!.characterDocumentMountPointId).toBe(made.vault);
    expect(everythingOf(made.vault).links).toEqual(files);
    expect((await repos().docMountPoints.findById(made.vault))!.name).toBe(name);
    expect(result.warnings).toEqual([expect.stringMatching(/was left as it was.*disk I\/O error/)]);
  });

  it('that was deleted while the import ran leaves the character with the one it was given', async () => {
    const made = await withPortrait(`Octavia Birch ${counter}`);
    justBeforeWriting('Atlas/Lighthouse.md', async () => { await deleteStore(made.vault); });

    const result = await importOver(made.file);

    expect(result.warnings).toContainEqual(expect.stringMatching(/was deleted while the import ran/));
    expect((await repos().characters.findByIdRaw(made.id))!.characterDocumentMountPointId).not.toBe(made.vault);
    expect((await repos().characters.findById(made.id))?.description).toBe('As exported.');
  });
});
