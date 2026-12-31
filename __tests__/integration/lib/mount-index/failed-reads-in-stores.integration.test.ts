/**
 * What the stores, the albums and the files make of a read that fails
 * (refactor 5.1, S1.P19), on a real instance:
 *
 * - "could not be read" is never "not here yet", "no vault" or "nothing there"
 *   where something is decided by it;
 * - the row of an owner answers for its name and its pointers, so a store that
 *   is broken costs only what is in it;
 * - what was written is not reported as failed because of the read after it.
 *
 * `whileReadsFail` makes chosen statements fail with the driver's disk error.
 * Most single-row reads of the stores still answer empty then (`readFailure` is
 * `'fallback'`); `asAfterTheFlip` runs a call as it will be once they throw.
 */

jest.unmock('@/lib/auth/session');
jest.unmock('@/lib/file-storage/character-vault-bridge');
jest.unmock('@/lib/file-storage/user-uploads-bridge');
jest.unmock('@/lib/files/tag-inheritance');
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true,
    waitForReady: async () => true,
    areMigrationsComplete: () => true,
    isPepperResolved: () => true,
    getPhase: () => 'complete',
    getPepperState: () => 'resolved',
    getStructuralProblems: () => [],
    getStartupStop: () => null,
  },
}));

import { existsSync, promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';

import '../../../helpers/real-instance-mocks';
import { whileReadsFail, type Matches } from '../../../helpers/failing-reads';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { withStrictRepositoryFailures as asAfterTheFlip } from '@/lib/database/repositories/strict-failures';
import { resolveDocEditPath, resolveMountPointRef } from '@/lib/doc-edit/path-resolver';
import { listAllReadableStores } from '@/lib/documents/operator-doc-actions';
import { filterForCollage } from '@/lib/dynamic-backgrounds/eligibility';
import { getCharacterVaultStore } from '@/lib/file-storage/character-vault-bridge';
import { getUserUploadsStore, requireUserUploadsStore, writeUserUploadToMountStore } from '@/lib/file-storage/user-uploads-bridge';
import { findOverwritten } from '@/lib/files/overwrite-utils';
import { getInheritedTags } from '@/lib/files/tag-inheritance';
import { ensureBuiltInStores } from '@/lib/mount-index/built-in-stores';
import { moveDatabaseFolder, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { deleteFile, linkFile } from '@/lib/mount-index/file-ops';
import { scanAllMountPoints } from '@/lib/mount-index/scan-runner';
import { convertStoreToDatabase } from '@/lib/mount-index/store-admin';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { listAvatarRolls } from '@/lib/photos/avatar-rolls-service';
import { listCharacterGallery, removeFromCharacterGallery, saveToCharacterGallery } from '@/lib/photos/character-gallery-service';
import { listAllPhotoAlbumOptions } from '@/lib/photos/photo-album-options';
import { withGenerationModeration } from '@/lib/photos/uncensored-images';
import { removeFromUserGallery, saveToUserGallery } from '@/lib/photos/user-gallery-service';
import { managedFieldNoteFor } from '@/lib/tools/handlers/doc-edit/shared';
import { GET as imagesGet } from '@/server/routes/v1/images/route';
import { GET as mountPointsGet } from '@/server/routes/v1/mount-points/route';
import { GET as projectStoresGet } from '@/server/routes/v1/projects/[id]/mount-points/route';
import { GET as searchGet } from '@/server/routes/v1/ui/search/route';

jest.setTimeout(60_000);

let instance: RealInstance;
const repos = () => getRepositories();
const mainDb = () => getRawDatabase()!;
const mountIndex = () => getRawMountIndexDatabase()!;
const get = (path: string) => new Request(`http://localhost/api/v1/${path}`);
const paramsOf = (params: Record<string, string>) => ({ params: Promise.resolve(params) }) as never;
const png = (r: number): Promise<Buffer> =>
  sharp({ create: { width: 32, height: 24, channels: 3, background: { r, g: 20, b: 90 } } }).png().toBuffer();

/** One row of a table, asked for by a value among the arguments. */
const rowOf = (table: string, value: string): Matches => (sql, args) =>
  new RegExp(`FROM\\s+"?${table}"?`).test(sql) && args.flat().includes(value);
/** The links that hold some bytes. */
const linksByHash: Matches = (sql) => /FROM "?doc_mount_file_links"?/.test(sql) && /"?sha256"?\s*=\s*\?/.test(sql);
/** The links of a store, all of them or those a folder's move is about. */
const linksOfStore = (mountPointId: string): Matches => (sql, args) =>
  /FROM "?doc_mount_file_links"?/.test(sql) && args[0] === mountPointId && !/relativePath = \? COLLATE NOCASE\s*$/.test(sql);
/** The count of the links of one content row. */
const linkCountOfContent: Matches = (sql) =>
  /COUNT\(\*\)[\s\S]*FROM "?doc_mount_file_links"?\s+WHERE\s+"?fileId"? = \?/i.test(sql);

/** A vault id of the row, whatever its store looks like. */
const vaultOf = async (id: string) => (await repos().characters.findByIdRaw(id))!.characterDocumentMountPointId!;

async function character(name: string): Promise<{ id: string; vault: string }> {
  const { id } = await repos().characters.create({ name } as never);
  return { id, vault: await vaultOf(id) };
}

/** A store of its own, and a way to damage its row and mend it. */
const store = (name: string) => repos().docMountPoints.create({
  name, basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [],
  enabled: true, scanStatus: 'idle', conversionStatus: 'idle', fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
} as never);
async function whileDamaged<T>(mountPointId: string, work: () => Promise<T>): Promise<T> {
  const set = (value: string) => mountIndex().prepare('UPDATE doc_mount_points SET mountType = ? WHERE id = ?').run(value, mountPointId);
  set('a drawer');
  try { return await work(); } finally { set('database'); }
}

const pathsIn = async (mountPointId: string) =>
  (await repos().docMountFileLinks.findByMountPointId(mountPointId)).map((link) => link.relativePath).sort();
const photosIn = async (mountPointId: string) =>
  (await pathsIn(mountPointId)).filter((path) => path.startsWith('photos/'));

/** A character, and a project, whose rows are sound and whose stores are not. */
let broken: { id: string; vault: string };
let brokenProject: { id: string; storeId: string };

beforeAll(async () => {
  instance = await startRealInstance('failed-reads-in-stores', { template: true });
  await ensureBuiltInStores();
  broken = await character('Broken');
  await writeDatabaseDocument(broken.vault, 'properties.json', '{ "title": oops');
  await expect(repos().characters.findById(broken.id)).rejects.toThrow();
  const { id } = await repos().projects.create({ name: 'Voyage', characterRoster: [], state: {} } as never);
  brokenProject = { id, storeId: (await repos().projects.findByIdRaw(id))!.officialMountPointId! };
  await writeDatabaseDocument(brokenProject.storeId, 'properties.json', '{ "color": oops');
  await expect(repos().projects.findById(id)).rejects.toThrow();
}, 240_000);
afterEach(() => { jest.restoreAllMocks(); });
afterAll(async () => { await instance?.stop(); });

// ─── "Could not be read" is not "not here" ───────────────────────────────────

describe('saving a picture that the album may hold already', () => {
  it("refuses a character's album when what it holds cannot be read, and writes no second copy", async () => {
    const { id, vault } = await character('Olive');
    const save = async () => saveToCharacterGallery({
      characterId: id, data: await png(1), filename: 'lamp.png', mimeType: 'image/png', repos: repos(),
    } as never);
    await save();

    const outcome = await whileReadsFail(mountIndex(), linksByHash, save);

    expect(outcome.hits).toBeGreaterThan(0);
    expect(await photosIn(vault)).toHaveLength(1);
    expect(outcome.error).toMatchObject({ code: 'READ_FAILED' });
  });

  it("refuses the user's gallery in the same way", async () => {
    const { id, vault } = await character('Prosper');
    const { linkId } = await saveToCharacterGallery({
      characterId: id, data: await png(2), filename: 'kite.png', mimeType: 'image/png', repos: repos(),
    } as never);
    const save = () => saveToUserGallery({ linkId, userId: SINGLE_USER_ID, repos: repos() } as never);
    await save();
    const uploads = (await requireUserUploadsStore()).mountPointId;
    const before = await photosIn(uploads);

    const outcome = await whileReadsFail(mountIndex(), linksByHash, save);

    expect(vault).not.toBe(uploads);
    expect(await photosIn(uploads)).toEqual(before);
    expect(outcome.error).toMatchObject({ code: 'READ_FAILED' });
  });

  it('is not kept from an album by a damaged store that holds the same picture', async () => {
    const other = await store('Attic');
    const data = await png(3);
    await storeMountFile({
      mountPointId: other.id, relativePath: 'attic.png', data, originalFileName: 'attic.png', originalMimeType: 'image/png',
    } as never);
    const { id, vault } = await character('Quill');
    await whileDamaged(other.id, () => saveToCharacterGallery({
      characterId: id, data, filename: 'attic.png', mimeType: 'image/png', repos: repos(),
    } as never));
    expect(await photosIn(vault)).toHaveLength(1);
  });
});

describe('a store that could not be looked up is not a store that is not there', () => {
  it("a character's vault", async () => {
    const { id, vault } = await character('Rosalind');
    const row = await whileReadsFail(mainDb(), rowOf('characters', id), () => getCharacterVaultStore(id));
    expect(row.error).toMatchObject({ code: 'READ_FAILED' });
    const mount = await whileReadsFail(mountIndex(), rowOf('doc_mount_points', vault), () => getCharacterVaultStore(id));
    expect(mount.error).toMatchObject({ code: 'READ_FAILED' });
  });

  it('the vault a character calls "self"', async () => {
    const { id } = await character('Silas');
    const ref = await whileReadsFail(mainDb(), rowOf('characters', id), () => resolveMountPointRef('self', id));
    expect(ref.error).toMatchObject({ code: 'READ_FAILED' });
  });

  it('the row of the vault she calls "self"', async () => {
    const { id, vault } = await character('Sabine');
    const open = () => resolveDocEditPath('document_store', 'Notes/tide.md', { characterId: id, mountPoint: 'self' } as never);
    const { hits, result } = await whileReadsFail(mountIndex(), rowOf('doc_mount_points', vault), open, Number.POSITIVE_INFINITY);
    expect(result).toMatchObject({ mountPointId: vault });
    expect(hits).toBeGreaterThan(0);
    for (let nth = 1; nth <= hits; nth++) {
      const outcome = await whileReadsFail(mountIndex(), rowOf('doc_mount_points', vault), open, nth);
      expect({ nth, code: (outcome.error as { code?: string } | undefined)?.code }).toEqual({ nth, code: 'READ_FAILED' });
    }
  });

  it('the vault whose core a character may not open', async () => {
    const { id, vault } = await character('Wilhelmina');
    // The vault is reached by its id through the pool; only the guard's own lookup fails.
    const guarded = () => resolveDocEditPath('document_store', 'Prompts/voice.md', {
      characterId: id, mountPoint: vault, guardOwnVault: true,
    } as never);
    await expect(guarded()).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    const { hits } = await whileReadsFail(mainDb(), rowOf('characters', id), guarded, Number.POSITIVE_INFINITY);
    for (let nth = 1; nth <= hits; nth++) {
      const outcome = await whileReadsFail(mainDb(), rowOf('characters', id), guarded, nth);
      expect({ nth, refused: outcome.error !== undefined }).toEqual({ nth, refused: true });
    }
  });

  it("a project's own store, where an upload looks for the file it replaces", async () => {
    const project = await repos().projects.create({ name: 'Ledger', characterRoster: [], state: {} } as never);
    const params = { projectId: project.id, folderPath: '/', filename: 'map.pdf', category: 'DOCUMENT' };
    expect(await findOverwritten(repos(), params)).toBeNull();
    const inProject = await whileReadsFail(mainDb(), rowOf('projects', project.id), () => findOverwritten(repos(), params));
    expect(inProject.error).toMatchObject({ code: 'READ_FAILED' });
  });

  it('Quilltap Uploads', async () => {
    const params = { projectId: null, folderPath: '/', filename: 'map.pdf', category: 'DOCUMENT' };
    const uploads = (await requireUserUploadsStore()).mountPointId;
    const found = await whileReadsFail(mountIndex(), rowOf('doc_mount_points', uploads), () => getUserUploadsStore());
    expect(found.error).toMatchObject({ code: 'READ_FAILED' });
    const loose = await whileReadsFail(mountIndex(), rowOf('doc_mount_points', uploads),
      () => findOverwritten(repos(), params));
    expect(loose.error).toMatchObject({ code: 'READ_FAILED' });
  });
});

it('a folder is not moved without its files when they cannot be listed', async () => {
  const { id } = await store('Harbour');
  await writeDatabaseDocument(id, 'Lore/Deep/tide.md', 'High at six.');
  await writeDatabaseDocument(id, 'Lore/moon.md', 'Full.');
  const foldersOf = async () => (await repos().docMountFolders.findByMountPointId(id)).map((folder) => folder.path).sort();

  const move = () => moveDatabaseFolder(id, 'Lore', 'Old/Lore');
  const { hits } = await whileReadsFail(mountIndex(), linksOfStore(id), move, Number.POSITIVE_INFINITY);
  expect(hits).toBeGreaterThan(0);
  expect(await pathsIn(id)).toEqual(['Old/Lore/Deep/tide.md', 'Old/Lore/moon.md']);
  await moveDatabaseFolder(id, 'Old/Lore', 'Lore');

  for (let nth = 1; nth <= hits; nth++) {
    // Into a parent that is not there yet, which a refused move does not make.
    const before = await foldersOf();
    const outcome = await whileReadsFail(mountIndex(), linksOfStore(id), () => moveDatabaseFolder(id, 'Lore', 'New/Lore'), nth);
    expect(outcome.error).toMatchObject({ code: 'READ_FAILED' });
    expect(await pathsIn(id)).toEqual(['Lore/Deep/tide.md', 'Lore/moon.md']);
    expect(await foldersOf()).toEqual(before);
  }
  // The links stay in their folders when it does move.
  const deep = (await repos().docMountFolders.findByMountPointAndPath(id, 'Lore/Deep'))!.id;
  await move();
  const moved = (await repos().docMountFileLinks.findByMountPointAndPath(id, 'Old/Lore/Deep/tide.md'))!;
  expect(moved.folderId).toBe(deep);
});

it('a picture whose record cannot be read is not taken for a moderated one', async () => {
  const picture = { linkId: crypto.randomUUID(), sha256: 'f'.repeat(64), meta: null };
  const verdicts: Matches = (sql) => /generationModeration/.test(sql) && /doc_mount_link_meta/.test(sql);
  const collage = await whileReadsFail(mountIndex(), verdicts,
    () => filterForCollage([picture] as never, { allowUncensored: false }, repos()));
  expect(collage.error).toMatchObject({ code: 'READ_FAILED' });
  // A gallery only loses the badge.
  const badges = await whileReadsFail(mountIndex(), verdicts, () => withGenerationModeration(repos(), [picture]));
  expect(badges.result).toEqual([{ ...picture, generationModeration: null }]);
});

it('the list of every picture is answered without the badge when the verdicts cannot be read', async () => {
  const { linkId } = await writeUserUploadToMountStore({
    filename: 'buoy.png', content: await png(5), contentType: 'image/png', subfolder: 'images',
    meta: { category: 'IMAGE', source: 'GENERATED', generationModeration: 'uncensored-profile' },
  });
  const list = async () => {
    const response = await imagesGet(get('images'));
    const { data } = await response.json() as { data?: { id: string; generationModeration: string | null }[] };
    return { status: response.status, badge: data?.find((image) => image.id === linkId)?.generationModeration };
  };
  expect(await list()).toEqual({ status: 200, badge: 'uncensored-profile' });

  const verdicts: Matches = (sql) => /generationModeration"?\s+IN\s*\(/i.test(sql);
  const outcome = await whileReadsFail(mountIndex(), verdicts, list);
  expect(outcome.hits).toBeGreaterThan(0);
  expect(outcome.result).toEqual({ status: 200, badge: null });
});

it('a scan of every store reports the one it could not read, and scans the others', async () => {
  const lost = await store('Lost');
  const found = await store('Found');
  const outcome = await whileReadsFail(mountIndex(), (sql, args) => /SELECT/.test(sql) && rowOf('doc_mount_points', lost.id)(sql, args),
    () => scanAllMountPoints({ only: 'database', reportStartupProgress: false }));
  expect(outcome.error).toBeUndefined();
  const result = outcome.result!.find((scan) => scan.mountPointId === lost.id);
  expect(result?.errors).toHaveLength(1);
  expect(outcome.result!.find((scan) => scan.mountPointId === found.id)?.errors).toEqual([]);
});

it('a scan reports a store whose row is damaged, once over its two passes', async () => {
  const { id } = await store('Splinter');
  await whileDamaged(id, async () => {
    const pass = async (only?: 'database' | 'filesystem') =>
      (await scanAllMountPoints({ only, reportStartupProgress: false })).filter((scan) => scan.mountPointId === id);
    expect(await pass('database')).toEqual([expect.objectContaining({ errors: [expect.any(String)], filesScanned: 0 })]);
    expect(await pass('filesystem')).toEqual([]);
    expect(await pass()).toHaveLength(1);
  });
});

// ─── The row of an owner answers for its name and its pointers ───────────────

describe('an owner whose store is broken', () => {
  it("does not take a character's albums with it", async () => {
    expect(await listCharacterGallery({ characterId: broken.id, repos: repos() } as never)).toMatchObject({ total: 0 });
    expect(await listAvatarRolls({ characterId: broken.id, repos: repos() } as never)).toMatchObject({ total: 0 });
    const { linkId } = await saveToCharacterGallery({
      characterId: broken.id, data: await png(4), filename: 'sail.png', mimeType: 'image/png', repos: repos(),
    } as never);
    expect(await removeFromCharacterGallery({ characterId: broken.id, linkId, repos: repos() } as never)).toMatchObject({ deleted: true });
  });

  it('keeps its stores under their own headings', async () => {
    const albums = await listAllPhotoAlbumOptions(repos());
    expect(albums.find((album) => album.mountPointId === brokenProject.storeId)).toMatchObject({ kind: 'project' });
    const stores = await listAllReadableStores(repos());
    expect(stores.find((option) => option.mountPointId === broken.vault)).toMatchObject({ characterId: broken.id });
  });

  it('gives a file its tags', async () => {
    const tag = await repos().tags.create({ name: 'Nautical', nameLower: 'nautical' } as never);
    mainDb().prepare('UPDATE characters SET tags = ? WHERE id = ?').run(JSON.stringify([tag.id]), broken.id);
    expect(await getInheritedTags([broken.id])).toEqual([tag.id]);
  });
});

it("a search leaves out every character's vault, and says so, when the archived ones cannot be told apart", async () => {
  const { id, vault } = await character('Xanthe');
  await writeDatabaseDocument(vault, 'Notes/periwinkle.md', 'periwinkle');
  mainDb().prepare('UPDATE characters SET archivedAt = ? WHERE id = ?').run('2026-01-01T00:00:00.000Z', id);
  const search = async () => (await searchGet(get('ui/search?q=periwinkle&types=documents'))).json();
  expect(await search()).toMatchObject({ groups: [] });

  const everyCharacter: Matches = (sql, args) => /FROM\s+"?characters"?/.test(sql) && args.length === 0;
  const outcome = await whileReadsFail(mainDb(), everyCharacter, search);
  expect(outcome.hits).toBeGreaterThan(0);
  expect(outcome.result).toMatchObject({ groups: [], vaultsUnread: true });
});

// ─── What an answer leaves out is said ───────────────────────────────────────

describe('a store whose row is damaged', () => {
  it('is named by the search bar and the document menu', async () => {
    const { id } = await store('Cellar');
    await writeDatabaseDocument(id, 'lanternfish.md', 'It glows.');
    await whileDamaged(id, async () => {
      const search = await searchGet(get('ui/search?q=lanternfish&types=documents'));
      expect(await search.json()).toMatchObject({ groups: [], unreadStores: 1 });
      const menu = await mountPointsGet(get('mount-points?action=search-files&q=lanternfish'));
      expect(await menu.json()).toEqual({ results: [], unreadStores: 1 });
    });
    const sound = await (await searchGet(get('ui/search?q=lanternfish&types=documents'))).json();
    expect(sound).not.toHaveProperty('unreadStores');
  });

  it('is named in the list of a project, beside the others', async () => {
    const project = await repos().projects.create({ name: 'Almanac', characterRoster: [], state: {} } as never);
    const [kept, lost] = [await store('Shelf'), await store('Trunk')];
    await repos().projectDocMountLinks.link(project.id, kept.id);
    await repos().projectDocMountLinks.link(project.id, lost.id);
    const listed = await whileDamaged(lost.id, async () =>
      (await projectStoresGet(get(`projects/${project.id}/mount-points`), paramsOf({ id: project.id }))).json());
    expect(listed.mountPoints.map((mp: { id: string }) => mp.id)).toContain(kept.id);
    expect(listed.unread).toEqual([lost.id]);
  });
});

// ─── A read after the write ──────────────────────────────────────────────────

describe('what was done is not reported as failed when the read after it fails', () => {
  /** Fail the last of the reads that `work` makes and `matches` knows. */
  async function lastReadFailing<T>(matches: Matches, prepare: () => Promise<() => Promise<T>>) {
    const { hits } = await whileReadsFail(mountIndex(), matches, await prepare(), Number.POSITIVE_INFINITY);
    expect(hits).toBeGreaterThan(0);
    const work = await prepare();
    return whileReadsFail(mountIndex(), matches, () => asAfterTheFlip(work), hits);
  }

  it('a picture taken out of an album; whether its bytes went is then not claimed', async () => {
    const { id } = await character('Tamsin');
    let shade = 10;
    const outcome = await lastReadFailing(linkCountOfContent, async () => {
      const { linkId } = await saveToCharacterGallery({
        characterId: id, data: await png(shade++), filename: 'gull.png', mimeType: 'image/png', repos: repos(),
      } as never);
      return () => removeFromCharacterGallery({ characterId: id, linkId, repos: repos() } as never);
    });
    expect(outcome.result).toEqual({ deleted: true, fileGC: false });
  });

  it("a picture taken out of the user's gallery", async () => {
    const { id } = await character('Ulric');
    let shade = 30;
    const outcome = await lastReadFailing(linkCountOfContent, async () => {
      const kept = await saveToCharacterGallery({
        characterId: id, data: await png(shade++), filename: 'tern.png', mimeType: 'image/png', repos: repos(),
      } as never);
      const { linkId } = await saveToUserGallery({ linkId: kept.linkId, userId: SINGLE_USER_ID, repos: repos() } as never);
      return () => removeFromUserGallery({ linkId, repos: repos() } as never);
    });
    expect(outcome.result).toEqual({ deleted: true, fileGC: false });
  });

  it('a document stored, or deleted, in a store', async () => {
    const { id } = await store('Quay');
    let n = 0;
    const at = (path: () => string): Matches => (sql, args) =>
      /FROM "?doc_mount_file_links"?/.test(sql) && args.includes(path());
    const stored = await lastReadFailing(at(() => `note-${n}.md`), async () => {
      const relativePath = `note-${++n}.md`;
      return () => storeMountFile({
        mountPointId: id, relativePath, data: Buffer.from('Ebb.'), originalFileName: relativePath, originalMimeType: 'text/markdown',
      } as never);
    });
    expect(stored.error).toBeUndefined();
    expect(stored.result).toMatchObject({ kind: 'document', relativePath: `note-${n}.md` });

    const deleted = await lastReadFailing(at(() => `note-${n}.md`), async () => {
      await writeDatabaseDocument(id, `note-${++n}.md`, 'Flood.');
      const relativePath = `note-${n}.md`;
      return () => deleteFile({ mountPointId: id, relativePath });
    });
    expect(deleted.error).toBeUndefined();
    expect(deleted.result).toMatchObject({ deleted: true });
  });

  it('a store converted; but a hard link on disk that cannot be recorded is taken back, and is an error (S8.P10)', async () => {
    const basePath = await fs.mkdtemp(path.join(os.tmpdir(), 'failed-reads-shelf-'));
    try {
      await fs.writeFile(path.join(basePath, 'tide.md'), 'High at six.');
      const { id } = await repos().docMountPoints.create({
        name: 'Boathouse', basePath, mountType: 'filesystem', storeType: 'documents', includePatterns: [], excludePatterns: [],
        enabled: true, scanStatus: 'idle', conversionStatus: 'idle', fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
      } as never);
      await scanAllMountPoints({ only: 'filesystem', reportStartupProgress: false });

      const made = path.join(basePath, 'ebb.md');
      const afterTheLink: Matches = (sql) => /FROM "?doc_mount_file_links"?/.test(sql) && existsSync(made);
      const linked = await whileReadsFail(mountIndex(), afterTheLink, () => asAfterTheFlip(() => linkFile({
        sourceMountPointId: id, sourcePath: 'tide.md', destMountPointId: id, destPath: 'ebb.md',
      } as never)));
      expect(linked.hits).toBeGreaterThan(0);
      expect(linked.error).toMatchObject({ code: 'VERIFY_FAILED' });
      expect(existsSync(made)).toBe(false);
      expect(await repos().docMountFileLinks.findByMountPointAndPath(id, 'ebb.md')).toBeNull();

      const row = mountIndex().prepare('SELECT mountType, conversionStatus FROM doc_mount_points WHERE id = ?');
      const isConverted: Matches = (sql, args) => rowOf('doc_mount_points', id)(sql, args)
        && JSON.stringify(row.get(id)) === JSON.stringify({ mountType: 'database', conversionStatus: 'idle' });
      const converted = await whileReadsFail(mountIndex(), isConverted, () => asAfterTheFlip(() => convertStoreToDatabase(id)));
      expect(converted.hits).toBeGreaterThan(0);
      expect(converted.error).toBeUndefined();
      expect(converted.result!.mountPoint).toMatchObject({ mountType: 'database', conversionStatus: 'idle' });
      expect(row.get(id)).toEqual({ mountType: 'database', conversionStatus: 'idle' });
    } finally {
      await fs.rm(basePath, { recursive: true, force: true });
    }
  });

  it('a tool that wrote a file of a vault; only the note about the file is left out', async () => {
    const { id, vault } = await character('Yolanda');
    const note = () => managedFieldNoteFor({ mountPointId: vault, relativePath: 'identity.md' } as never, { characterId: id } as never, 'read');
    expect(await note()).not.toBe('');
    expect((await whileReadsFail(mainDb(), rowOf('characters', id), note)).result).toBe('');
  });
});
