/**
 * @jest-environment node
 *
 * The boot step `settleLegacyFileReferences` (refactor 4.17 file identity
 * spec §5.4, Phase 4): files each disk-keyed `files` row into a store and
 * records its alias, rewrites the main database's references through the
 * aliases (real SQLite), then a project's background pointers through the
 * project repository and item pictures through the families' own doors (the
 * Inventory here, whose `updateMany` runs the step's guard inside the folder's
 * write chain). It waits for the migration's ledger row, files a store-less
 * project's row into Uploads, aliases bytes a store already holds instead of
 * writing them again, files a stray only when a stored reference names it,
 * and marks itself done after a pass with no failure a retry could cure (a
 * row whose bytes are gone is not one); a boot after that reads nothing.
 *
 * Guards: lib/startup/settle-legacy-file-references.ts
 */

import path from 'path';

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));
jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  logger.child = jest.fn(() => logger);
  return { logger };
});

let flagDone = false;
jest.mock('@/lib/instance-settings', () => ({
  isFileReferenceRetargetDone: jest.fn(async () => flagDone),
  markFileReferenceRetargetDone: jest.fn(async () => { flagDone = true; }),
  getGeneralMountPointId: jest.fn(async () => 'mp-general'),
}));
jest.mock('@/migrations/lib/ledger-read', () => ({ isMigrationRecordedIn: jest.fn(() => true) }));
jest.mock('@/lib/file-storage/project-store-bridge', () => ({ resolveProjectUploadTarget: jest.fn() }));
// The stored form of a row's bytes, for the by-hash lookup: here, the bytes themselves.
jest.mock('@/lib/mount-index/normalize-blob-image', () => ({
  transcodeBlobForStore: jest.fn(async (input: { data: Buffer }) => ({
    sha256: require('crypto').createHash('sha256').update(input.data).digest('hex'),
  })),
}));

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }));
jest.mock('@/lib/database/repositories/main-db', () => ({ requireMainDb: jest.fn() }));
jest.mock('@/lib/mount-index/reach', () => ({ classifyMount: jest.fn() }));
jest.mock('@/lib/file-storage/manager', () => ({ fileStorageManager: { downloadFile: jest.fn() } }));
jest.mock('@/lib/file-storage/library-file-writer', () => ({ writeLibraryFileBytes: jest.fn() }));
// The stray module's own writers; only its `isLoose` is used here.
jest.mock('@/lib/file-storage/user-uploads-bridge', () => ({
  writeUserUploadToMountStore: jest.fn(),
  getUserUploadsStore: jest.fn(async () => ({ mountPointId: 'mp-uploads', mountPointName: 'Quilltap Uploads' })),
}));
jest.mock('@/lib/files/thumbnail-utils', () => ({ canGenerateThumbnail: jest.fn(), cleanupThumbnails: jest.fn() }));
jest.mock('@/lib/wardrobe/vault-writes', () => ({ readMountItems: jest.fn(async () => []), updateManyInMount: jest.fn(async () => []) }));
jest.mock('@/lib/atlas/vault-writes', () => ({ readMountAtlas: jest.fn(async () => []), updateAtlasManyInMount: jest.fn() }));
jest.mock('@/lib/disguises/vault-writes', () => ({ readMountDisguises: jest.fn(async () => []), updateDisguisesManyInMount: jest.fn() }));
jest.mock('@/lib/inventory/vault-writes', () => ({ readMountInventory: jest.fn(), updateInventoryManyInMount: jest.fn() }));

import { settleLegacyFileReferences } from '@/lib/startup/settle-legacy-file-references';
import { getRepositories } from '@/lib/repositories/factory';
import { requireMainDb } from '@/lib/database/repositories/main-db';
import { classifyMount } from '@/lib/mount-index/reach';
import { fileStorageManager } from '@/lib/file-storage/manager';
import { writeLibraryFileBytes } from '@/lib/file-storage/library-file-writer';
import { FileContentMissingError } from '@/lib/file-storage/errors';
import { readMountInventory, updateInventoryManyInMount } from '@/lib/inventory/vault-writes';
import { markFileReferenceRetargetDone } from '@/lib/instance-settings';
import { isMigrationRecordedIn } from '@/migrations/lib/ledger-read';
import { resolveProjectUploadTarget } from '@/lib/file-storage/project-store-bridge';
import { createHash } from 'crypto';
import { RETARGET_MIGRATION_ID } from '@/lib/startup/settle-legacy-file-references';
import { retargetFileReferencesToLinksMigration } from '@/migrations/scripts/retarget-file-references-to-links-v1';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const STORE = 'mp-project-store';
const VAULT_ARCHIVED = 'mp-archived-vault';

interface Item { id: string; imageFileId: string | null }

let mainDb: any;
let aliasStore: Map<string, string>;
let liveLinks: Set<string>;
let projects: Array<{ id: string; storyBackgroundImageId: string | null; staticBackgroundImageId: string | null }>;
let inventory: Map<string, Item[]>;
let fileRows: Array<Record<string, unknown>>;
/** Links each store already holds, by content hash (the by-hash lookup). */
let storeHashes: Array<{ id: string; mountPointId: string; sha256: string; relativePath: string; fileName: string }>;
let repos: any;

function makeRepos() {
  return {
    files: {
      findAllOrThrow: jest.fn(async () => fileRows.map(row => ({ ...row }))),
      update: jest.fn(async (id: string, patch: Record<string, unknown>) => {
        const row = fileRows.find(r => r.id === id)!;
        Object.assign(row, patch);
        return row;
      }),
    },
    docMountFileLinks: {
      findByIdWithContent: jest.fn(async (id: string) => (liveLinks.has(id) ? { id, fileId: `content-of-${id}`, mountPointId: 'mp-uploads' } : null)),
      findInStoreBySha256: jest.fn(async (mountPointId: string, hashes: string[]) =>
        storeHashes
          .filter(l => l.mountPointId === mountPointId && hashes.includes(l.sha256))
          .map(l => ({ ...l, fileId: `content-of-${l.id}`, originalFileName: l.fileName, createdAt: '2026-01-01T00:00:00.000Z' }))),
    },
    docMountBlobs: {
      findByFileId: jest.fn(async (fileId: string) => ({ id: `blob-of-${fileId}`, fileId, storedMimeType: 'image/webp', sizeBytes: 7, sha256: 'b'.repeat(64) })),
    },
    docMountLinkAliases: {
      findAllWithLiveLink: jest.fn(async () =>
        [...aliasStore].filter(([, linkId]) => liveLinks.has(linkId)).map(([legacyFileId, linkId]) => ({ legacyFileId, linkId, matchedBy: 'inferred' }))),
      addAliases: jest.fn(async (rows: Array<{ legacyFileId: string; linkId: string }>) => {
        let added = 0;
        for (const row of rows) if (!aliasStore.has(row.legacyFileId)) { aliasStore.set(row.legacyFileId, row.linkId); added++; }
        return added;
      }),
    },
    projects: {
      findAllRawOrThrow: jest.fn(async () => projects.map(p => ({ id: p.id }))),
      findAll: jest.fn(async () => projects.map(p => ({ ...p }))),
      update: jest.fn(async (id: string, patch: Record<string, string>) => {
        const project = projects.find(p => p.id === id)!;
        Object.assign(project, patch);
        return project;
      }),
    },
    docMountPoints: {
      findAll: jest.fn(async () => [
        { id: STORE, mountType: 'database' },
        { id: VAULT_ARCHIVED, mountType: 'database' },
        { id: 'mp-folder', mountType: 'filesystem' },
      ]),
    },
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  flagDone = false;
  // From the migration: file-old was re-addressed to link-old.
  aliasStore = new Map([['file-old', 'link-old']]);
  liveLinks = new Set(['link-old', 'link-x']);
  projects = [{ id: 'project-1', storyBackgroundImageId: 'file-old', staticBackgroundImageId: 'link-x' }];
  inventory = new Map([[STORE, [{ id: 'item-1', imageFileId: 'file-old' }, { id: 'item-2', imageFileId: 'link-x' }, { id: 'item-3', imageFileId: null }]]]);

  storeHashes = [];
  jest.mocked(isMigrationRecordedIn).mockReturnValue(true);
  jest.mocked(resolveProjectUploadTarget).mockResolvedValue({ ok: true, target: { mountPointId: STORE, mountPointName: 'Project Files' } });
  fileRows = [
    { id: 'file-disk', storageKey: 'file-disk/scan.png', category: 'IMAGE', originalFilename: 'scan.png', mimeType: 'image/png', size: 99, sha256: 'c'.repeat(64), projectId: null, folderPath: '/', fileStatus: 'ok' },
    // A stray (loose bytes nothing filed): the stray-file tool's, never filed here.
    { id: 'file-stray', storageKey: 'dropped/by-hand.png', category: 'IMAGE', originalFilename: 'by-hand.png', mimeType: 'image/png', projectId: null, folderPath: '/', fileStatus: 'orphaned' },
    { id: 'file-disk-gone', storageKey: 'file-disk-gone/lost.png', category: 'IMAGE', originalFilename: 'lost.png', mimeType: 'image/png', projectId: null, folderPath: '/' },
    { id: 'file-archive', storageKey: 'file-archive/character-archive.qtap', category: 'ARCHIVE', originalFilename: 'a.qtap', mimeType: 'application/octet-stream' },
    { id: 'file-stored', storageKey: 'mount-blob:mp-uploads:blob-1', category: 'IMAGE', originalFilename: 'x.webp', mimeType: 'image/webp' },
  ];

  mainDb = new Database(':memory:');
  mainDb.exec(`CREATE TABLE chats ("id" TEXT PRIMARY KEY, "storyBackgroundImageId" TEXT)`);
  mainDb.exec(`CREATE TABLE characters ("id" TEXT PRIMARY KEY, "defaultImageId" TEXT)`);
  mainDb.prepare('INSERT INTO chats VALUES (?, ?)').run('chat-1', 'file-disk');
  mainDb.prepare('INSERT INTO chats VALUES (?, ?)').run('chat-2', 'file-disk-gone');
  jest.mocked(requireMainDb).mockReturnValue(mainDb);

  repos = makeRepos();
  jest.mocked(getRepositories).mockReturnValue(repos);

  jest.mocked(classifyMount).mockImplementation(async (id: string) =>
    id === VAULT_ARCHIVED
      ? { scope: 'character', ownerId: 'char-archived', ownerName: 'Tomb', archived: true } as never
      : { scope: 'project', ownerId: 'project-1', ownerName: 'Project', archived: false } as never);

  jest.mocked(fileStorageManager.downloadFile).mockImplementation(async (row: { id: string; storageKey?: string | null }) => {
    if (row.id === 'file-disk-gone') throw new FileContentMissingError(row.storageKey ?? '');
    return Buffer.from(`bytes of ${row.id}`);
  });
  jest.mocked(writeLibraryFileBytes).mockImplementation(async () => {
    liveLinks.add('link-recovered');
    return { storageKey: 'mount-blob:mp-uploads:blob-new', storedMimeType: 'image/webp', sizeBytes: 10, sha256: 'a'.repeat(64), linkId: 'link-recovered' };
  });

  // The kernel's updateMany: the guard runs against the folder as it is now, then the patches land.
  jest.mocked(readMountInventory).mockImplementation(async (mount: { mountPointId: string }) =>
    (inventory.get(mount.mountPointId) ?? []).map(item => ({ ...item })) as never);
  jest.mocked(updateInventoryManyInMount).mockImplementation((async (
    mount: { mountPointId: string },
    patches: Array<{ id: string; patch: Partial<Item> }>,
    opts: { guard?: (records: Item[]) => void } = {},
  ) => {
    const items = inventory.get(mount.mountPointId) ?? [];
    opts.guard?.(items);
    for (const { id, patch } of patches) Object.assign(items.find(i => i.id === id)!, patch);
    return patches.map(p => items.find(i => i.id === p.id));
  }) as never);
});

afterEach(() => {
  mainDb?.close();
});

/** Drop the stray row, so no folder is read to see whether a reference names it. */
function withoutStrays() {
  fileRows = fileRows.filter(row => row.fileStatus !== 'orphaned');
}

describe('settleLegacyFileReferences', () => {
  it('files a disk-keyed row into Quilltap Uploads under recovered/, records its alias and rewrites its references', async () => {
    const result = await settleLegacyFileReferences();

    expect(writeLibraryFileBytes).toHaveBeenCalledTimes(1);
    expect(writeLibraryFileBytes).toHaveBeenCalledWith(expect.objectContaining({
      filename: 'scan.png', projectId: null, subfolder: 'recovered',
    }));
    expect(aliasStore.get('file-disk')).toBe('link-recovered');
    expect(repos.docMountLinkAliases.addAliases).toHaveBeenCalledWith([{ legacyFileId: 'file-disk', linkId: 'link-recovered', matchedBy: 'recorded' }]);
    expect(mainDb.prepare('SELECT storyBackgroundImageId AS v FROM chats WHERE id = ?').get('chat-1')).toEqual({ v: 'link-recovered' });
    // Bytes gone: no alias, the reference is left, and it is not a failure.
    expect(aliasStore.has('file-disk-gone')).toBe(false);
    expect(mainDb.prepare('SELECT storyBackgroundImageId AS v FROM chats WHERE id = ?').get('chat-2')).toEqual({ v: 'file-disk-gone' });
    expect(result).toMatchObject({ filed: 1, noBytes: 1, errors: 0, done: true });
  });

  it('points the filed row at the store\'s copy (a fact: Quilltap wrote that link), and leaves a stray to the stray-file tool', async () => {
    await settleLegacyFileReferences();
    expect(fileRows[0]).toMatchObject({
      storageKey: 'mount-blob:mp-uploads:blob-new',
      mountLinkId: 'link-recovered',
      mimeType: 'image/webp',
      size: 10,
      sha256: 'a'.repeat(64),
      projectId: null,
    });
    // The row whose bytes are gone, the stray, the archive bundle and the stored row are untouched.
    expect(repos.files.update).toHaveBeenCalledTimes(1);
    expect(fileStorageManager.downloadFile).not.toHaveBeenCalledWith(expect.objectContaining({ id: 'file-stray' }));
    expect(aliasStore.has('file-stray')).toBe(false);
  });

  it('a pass cut off between the alias and the repoint repoints from the alias next boot, without filing a second copy', async () => {
    aliasStore.set('file-disk', 'link-recovered');
    liveLinks.add('link-recovered');

    const result = await settleLegacyFileReferences();

    expect(writeLibraryFileBytes).not.toHaveBeenCalled();
    expect(result).toMatchObject({ filed: 0, repointed: 1, errors: 0, done: true });
    expect(fileRows[0]).toMatchObject({ projectId: null });
    expect(fileRows[0]).toMatchObject({
      storageKey: 'mount-blob:mp-uploads:blob-of-content-of-link-recovered',
      mountLinkId: 'link-recovered',
    });
    expect(mainDb.prepare('SELECT storyBackgroundImageId AS v FROM chats WHERE id = ?').get('chat-1')).toEqual({ v: 'link-recovered' });
  });

  it('rewrites a project\'s properties through the project repository, leaving a link id alone', async () => {
    await settleLegacyFileReferences();
    expect(repos.projects.update).toHaveBeenCalledTimes(1);
    expect(repos.projects.update).toHaveBeenCalledWith('project-1', { storyBackgroundImageId: 'link-old' });
    expect(projects[0]).toMatchObject({ storyBackgroundImageId: 'link-old', staticBackgroundImageId: 'link-x' });
  });

  it('rewrites Inventory pictures through the family\'s door, and leaves an archived vault and a folder store alone', async () => {
    withoutStrays();
    const result = await settleLegacyFileReferences();
    expect(inventory.get(STORE)).toEqual([
      { id: 'item-1', imageFileId: 'link-old' },
      { id: 'item-2', imageFileId: 'link-x' },
      { id: 'item-3', imageFileId: null },
    ]);
    expect(updateInventoryManyInMount).toHaveBeenCalledTimes(1);
    expect(jest.mocked(readMountInventory).mock.calls.map(([mount]) => mount.mountPointId)).toEqual([STORE]);
    expect(result).toMatchObject({ itemsUpdated: 1, archivedVaultsSkipped: 1 });
  });

  it('records the step as done after a clean pass, and a boot after that reads nothing', async () => {
    expect((await settleLegacyFileReferences()).done).toBe(true);
    expect(markFileReferenceRetargetDone).toHaveBeenCalledTimes(1);
    jest.clearAllMocks();

    const second = await settleLegacyFileReferences();

    expect(second).toMatchObject({ alreadyDone: true, done: false });
    expect(getRepositories).not.toHaveBeenCalled();
    expect(repos.files.findAllOrThrow).not.toHaveBeenCalled();
    expect(markFileReferenceRetargetDone).not.toHaveBeenCalled();
  });

  it('an item that fails to save leaves the step unfinished, and the next boot saves it', async () => {
    jest.mocked(updateInventoryManyInMount).mockRejectedValueOnce(new Error('store is being converted'));

    const first = await settleLegacyFileReferences();

    expect(first).toMatchObject({ errors: 1, done: false });
    expect(markFileReferenceRetargetDone).not.toHaveBeenCalled();
    expect(inventory.get(STORE)![0].imageFileId).toBe('file-old');
    // Everything else still went through.
    expect(projects[0].storyBackgroundImageId).toBe('link-old');

    const second = await settleLegacyFileReferences();

    expect(second).toMatchObject({ errors: 0, done: true, filed: 0 });
    // The disk-keyed row has its alias, so it is not filed twice.
    expect(writeLibraryFileBytes).toHaveBeenCalledTimes(1);
    expect(inventory.get(STORE)![0].imageFileId).toBe('link-old');
  });

  it('an item changed after it was read is not overwritten; the step waits for the next boot', async () => {
    withoutStrays();
    jest.mocked(readMountInventory).mockImplementationOnce(async () => {
      const read = (inventory.get(STORE) ?? []).map(item => ({ ...item }));
      // Someone picks another picture between the read and the write chain.
      inventory.get(STORE)![0].imageFileId = 'link-x';
      return read as never;
    });

    const result = await settleLegacyFileReferences();

    expect(result).toMatchObject({ errors: 1, done: false });
    expect(inventory.get(STORE)![0].imageFileId).toBe('link-x');
  });

  it('a row whose project store refuses uploads is filed into Quilltap Uploads, and the step finishes', async () => {
    projects.push({ id: 'project-storeless', storyBackgroundImageId: null, staticBackgroundImageId: null });
    Object.assign(fileRows[0], { projectId: 'project-storeless', folderPath: '/notes' });
    jest.mocked(resolveProjectUploadTarget).mockResolvedValue({ ok: false, reason: 'Project project-storeless has no linked database-backed document store' });

    const result = await settleLegacyFileReferences();

    expect(writeLibraryFileBytes).toHaveBeenCalledWith(expect.objectContaining({ projectId: null, folderPath: null, subfolder: 'recovered' }));
    expect(fileRows[0]).toMatchObject({ mountLinkId: 'link-recovered', projectId: null });
    expect(result).toMatchObject({ filed: 1, projectFallbacks: 1, errors: 0, done: true });
  });

  it('a row whose folder the store would refuse is filed into Uploads under recovered/ with its own name', async () => {
    Object.assign(fileRows[0], { projectId: 'project-1', folderPath: '../../outside' });

    const result = await settleLegacyFileReferences();

    expect(writeLibraryFileBytes).toHaveBeenCalledWith(expect.objectContaining({ filename: 'scan.png', projectId: null, folderPath: null, subfolder: 'recovered' }));
    expect(result).toMatchObject({ projectFallbacks: 1, done: true });
  });

  it('a row of a project whose store takes uploads goes to that store, in its folder', async () => {
    Object.assign(fileRows[0], { projectId: 'project-1', folderPath: '/scans' });
    await settleLegacyFileReferences();
    expect(writeLibraryFileBytes).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'project-1', folderPath: '/scans' }));
    expect(fileRows[0]).toMatchObject({ projectId: 'project-1' });
  });

  it('a write that throws (a cure a retry could bring) leaves the step unfinished', async () => {
    jest.mocked(writeLibraryFileBytes).mockRejectedValueOnce(new Error('the store is being converted'));

    const result = await settleLegacyFileReferences();

    expect(result).toMatchObject({ filed: 0, errors: 1, done: false });
    expect(mainDb.prepare('SELECT storyBackgroundImageId AS v FROM chats WHERE id = ?').get('chat-1')).toEqual({ v: 'file-disk' });
  });

  it('a row whose bytes are missing from disk names nothing and does not hold the step open', async () => {
    jest.mocked(fileStorageManager.downloadFile).mockRejectedValue(new FileContentMissingError('gone'));

    const result = await settleLegacyFileReferences();

    expect(writeLibraryFileBytes).not.toHaveBeenCalled();
    expect(result).toMatchObject({ noBytes: 2, filed: 0, errors: 0, done: true });
  });

  it('bytes the target store already holds are aliased to that link, never written twice', async () => {
    const sha = createHash('sha256').update('bytes of file-disk').digest('hex');
    // A copy filed earlier (a pass cut off between the write and the alias), and one in the album.
    storeHashes = [
      { id: 'link-in-photos', mountPointId: 'mp-uploads', sha256: sha, relativePath: 'photos/scan.png', fileName: 'scan.png' },
      { id: 'link-earlier', mountPointId: 'mp-uploads', sha256: sha, relativePath: 'recovered/scan.png', fileName: 'scan.png' },
    ];
    liveLinks.add('link-earlier');

    const result = await settleLegacyFileReferences();

    expect(writeLibraryFileBytes).not.toHaveBeenCalled();
    expect(aliasStore.get('file-disk')).toBe('link-earlier');
    expect(fileRows[0]).toMatchObject({ mountLinkId: 'link-earlier', storageKey: 'mount-blob:mp-uploads:blob-of-content-of-link-earlier' });
    expect(mainDb.prepare('SELECT storyBackgroundImageId AS v FROM chats WHERE id = ?').get('chat-1')).toEqual({ v: 'link-earlier' });
    expect(result).toMatchObject({ foundInStore: 1, filed: 0, done: true });
  });

  it('a name alone never matches: bytes that differ are written', async () => {
    storeHashes = [{ id: 'link-same-name', mountPointId: 'mp-uploads', sha256: 'd'.repeat(64), relativePath: 'recovered/scan.png', fileName: 'scan.png' }];
    await settleLegacyFileReferences();
    expect(writeLibraryFileBytes).toHaveBeenCalledTimes(1);
    expect(aliasStore.get('file-disk')).toBe('link-recovered');
  });

  it('a stray a stored reference names is filed and its reference rewritten; one nothing names is left', async () => {
    mainDb.prepare('INSERT INTO characters VALUES (?, ?)').run('char-1', 'file-stray');
    fileRows.push({ id: 'file-stray-unused', storageKey: 'dropped/other.png', category: 'IMAGE', originalFilename: 'other.png', mimeType: 'image/png', projectId: null, folderPath: '/', fileStatus: 'orphaned' });

    const result = await settleLegacyFileReferences();

    expect(fileStorageManager.downloadFile).toHaveBeenCalledWith(expect.objectContaining({ id: 'file-stray' }));
    expect(fileStorageManager.downloadFile).not.toHaveBeenCalledWith(expect.objectContaining({ id: 'file-stray-unused' }));
    expect(mainDb.prepare('SELECT defaultImageId AS v FROM characters').get()).toEqual({ v: 'link-recovered' });
    expect(result).toMatchObject({ straysLeft: 1, done: true });
  });

  it('a stray an item picture names is filed too', async () => {
    inventory.get(STORE)!.push({ id: 'item-4', imageFileId: 'file-stray' });
    const result = await settleLegacyFileReferences();
    expect(fileStorageManager.downloadFile).toHaveBeenCalledWith(expect.objectContaining({ id: 'file-stray' }));
    expect(result).toMatchObject({ straysLeft: 0, done: true });
  });

  it('waits, and sets nothing, while the migration is not in the ledger', async () => {
    jest.mocked(isMigrationRecordedIn).mockReturnValue(false);

    const result = await settleLegacyFileReferences();

    expect(result).toMatchObject({ waitingForMigration: true, done: false });
    expect(isMigrationRecordedIn).toHaveBeenCalledWith(mainDb, 'retarget-file-references-to-links-v1');
    expect(getRepositories).not.toHaveBeenCalled();
    expect(markFileReferenceRetargetDone).not.toHaveBeenCalled();
    expect(writeLibraryFileBytes).not.toHaveBeenCalled();
    expect(RETARGET_MIGRATION_ID).toBe(retargetFileReferencesToLinksMigration.id);
  });

  it('counts the folder-backed stores whose item folders it did not read', async () => {
    const result = await settleLegacyFileReferences();
    expect(result.folderStoresSkipped).toBe(1);
  });

  it('a store list that comes back empty while Quilltap General exists is a failed read', async () => {
    repos.docMountPoints.findAll.mockResolvedValue([]);
    const result = await settleLegacyFileReferences();
    expect(result).toMatchObject({ done: false });
    expect(result.errors).toBeGreaterThan(0);
  });

  it('a project whose store cannot be read leaves the step unfinished', async () => {
    repos.projects.findAllRawOrThrow.mockResolvedValue([{ id: 'project-1' }, { id: 'project-broken' }]);

    const result = await settleLegacyFileReferences();

    expect(result).toMatchObject({ errors: 1, done: false });
  });
});
