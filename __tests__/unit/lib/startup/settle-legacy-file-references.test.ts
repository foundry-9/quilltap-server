/**
 * The boot step `settleLegacyFileReferences` (refactor 4.17 file identity
 * spec §5.4, Phase 4): files each disk-keyed retired `files` row (read through
 * `migrations/lib/legacy-file-rows.ts`, never written) into a store, records
 * its alias and moves the facts only the row held onto the link (refactor
 * 4.17 Phase 11), rewrites the main database's references through the
 * aliases (real SQLite), then a project's background pointers through the
 * project repository and item pictures through the families' own doors (the
 * Inventory here, whose `updateMany` runs the step's guard inside the folder's
 * write chain). It waits for the migration's ledger row, files a store-less
 * project's row into Uploads, aliases bytes a store already holds instead of
 * writing them again, files a stray only when a stored reference names it,
 * and marks itself done after a pass with no failure a retry could cure (a
 * row whose bytes are gone is not one); a boot after that reads nothing. A
 * row whose bytes a 4.4 sweep archived is filed from the archive, stray or
 * not, and brings a finished step back for one more pass that files only such
 * rows, until the archive pass's own marker is recorded (#721); a recovered
 * file the user deletes is not filed again.
 *
 * Guards: lib/startup/settle-legacy-file-references.ts
 */

import path from 'path';

jest.mock('@/lib/mount-index/store-write-guard', () => jest.requireActual('@/__tests__/helpers/stores-switched-on').storesSwitchedOn());
jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));
jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  logger.child = jest.fn(() => logger);
  return { logger };
});

let flagDone = false;
let sweepArchiveDone = false;
jest.mock('@/lib/instance-settings', () => ({
  isFileReferenceRetargetDone: jest.fn(async () => flagDone),
  markFileReferenceRetargetDone: jest.fn(async () => { flagDone = true; }),
  isFileReferenceSweepArchiveDone: jest.fn(async () => sweepArchiveDone),
  markFileReferenceSweepArchiveDone: jest.fn(async () => { sweepArchiveDone = true; }),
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
// The rehydrate step plans aliases over the raw mount index; absent here unless a test installs one.
jest.mock('@/lib/database/backends/sqlite/mount-index-client', () => ({
  getRawMountIndexDatabase: jest.fn(() => (global as Record<string, unknown>).__testMountDb ?? null),
  isMountIndexDegraded: jest.fn(() => !(global as Record<string, unknown>).__testMountDb),
}));
jest.mock('@/lib/database/repositories/main-db', () => ({ requireMainDb: jest.fn() }));
jest.mock('@/lib/mount-index/reach', () => ({ classifyMountOrThrow: jest.fn() }));
jest.mock('@/lib/file-storage/manager', () => ({ fileStorageManager: { readRawOrThrow: jest.fn() } }));
// The retired rows, read on the server's main connection: the test's rows
// here, and the rehydrate's `mount-blob:` rows from the test's main database.
jest.mock('@/migrations/lib/legacy-file-rows', () => ({
  ...jest.requireActual('@/migrations/lib/legacy-file-rows'),
  readLiveLegacyFileRows: jest.fn(),
  readLiveMountBlobFileRows: jest.fn(),
}));
// Where a 4.4 sweep archived a row's bytes: nowhere, unless a test says so.
jest.mock('@/migrations/lib/sweep-archives', () => ({ findSweepArchivedKey: jest.fn(() => null) }));
jest.mock('@/lib/paths', () => ({ ...jest.requireActual('@/lib/paths'), getFilesDir: jest.fn(() => '/instance/files') }));
jest.mock('@/lib/startup/startup-state', () => ({ startupState: { addMigrationWarning: jest.fn() } }));
jest.mock('@/lib/file-storage/library-file-writer', () => ({ writeLibraryFileBytes: jest.fn() }));
// The stray module's own writers; only its `isLoose` is used here.
jest.mock('@/lib/file-storage/user-uploads-bridge', () => ({
  writeUserUploadToMountStore: jest.fn(),
  getUserUploadsStore: jest.fn(async () => ({ mountPointId: 'mp-uploads', mountPointName: 'Quilltap Uploads' })),
}));
jest.mock('@/lib/characters/archive-bundles', () => ({
  readArchiveSidecar: jest.fn(async () => (global as Record<string, unknown>).__testSidecar ?? null),
}));
jest.mock('@/lib/files/thumbnail-utils', () => ({ canGenerateThumbnail: jest.fn(), cleanupThumbnails: jest.fn() }));
jest.mock('@/lib/wardrobe/vault-writes', () => ({ readMountItems: jest.fn(async () => []), updateManyInMount: jest.fn(async () => []) }));
jest.mock('@/lib/atlas/vault-writes', () => ({ readMountAtlas: jest.fn(async () => []), updateAtlasManyInMount: jest.fn() }));
jest.mock('@/lib/disguises/vault-writes', () => ({ readMountDisguises: jest.fn(async () => []), updateDisguisesManyInMount: jest.fn() }));
jest.mock('@/lib/inventory/vault-writes', () => ({ readMountInventory: jest.fn(), updateInventoryManyInMount: jest.fn() }));

import { readdressRehydratedVault, settleLegacyFileReferences } from '@/lib/startup/settle-legacy-file-references';
import { getRepositories } from '@/lib/repositories/factory';
import { requireMainDb } from '@/lib/database/repositories/main-db';
import { storeOwner } from '../../../helpers/store-owner';
import { classifyMountOrThrow } from '@/lib/mount-index/reach';
import { fileStorageManager } from '@/lib/file-storage/manager';
import { writeLibraryFileBytes } from '@/lib/file-storage/library-file-writer';
import { readLiveLegacyFileRows, readLiveMountBlobFileRows, readMountBlobFileRows } from '@/migrations/lib/legacy-file-rows';
import { readMountInventory, updateInventoryManyInMount } from '@/lib/inventory/vault-writes';
import { readMountDisguises, updateDisguisesManyInMount } from '@/lib/disguises/vault-writes';
import { ensureDocMountLinkAliasesTable } from '@/lib/database/backends/sqlite/doc-mount-link-aliases-ddl';
import { markFileReferenceRetargetDone } from '@/lib/instance-settings';
import { isMigrationRecordedIn } from '@/migrations/lib/ledger-read';
import { findSweepArchivedKey } from '@/migrations/lib/sweep-archives';
import { startupState } from '@/lib/startup/startup-state';
import { resolveProjectUploadTarget } from '@/lib/file-storage/project-store-bridge';
import { createHash } from 'crypto';
import type { SkippedRow } from '@/lib/database/repositories/every-row';
import { RETARGET_MIGRATION_ID } from '@/lib/startup/settle-legacy-file-references';
import { retargetFileReferencesToLinksMigration } from '@/migrations/scripts/retarget-file-references-to-links-v1';
import { fakeRepositories } from '../../../helpers/fake-repositories';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const STORE = 'mp-project-store';
const VAULT_ARCHIVED = 'mp-archived-vault';

const STORES = [
  { id: STORE, mountType: 'database' },
  { id: VAULT_ARCHIVED, mountType: 'database' },
  { id: 'mp-folder', mountType: 'filesystem' },
];

interface Item { id: string; imageFileId: string | null }

let mainDb: any;
let aliasStore: Map<string, string>;
let liveLinks: Set<string>;
let projects: Array<{ id: string; storyBackgroundImageId: string | null; staticBackgroundImageId: string | null }>;
/** What the lists of projects and stores leave out, as `readEvery` names it. */
let skippedProjects: SkippedRow[];
let skippedStores: SkippedRow[];
let inventory: Map<string, Item[]>;
let fileRows: Array<Record<string, unknown>>;
/** The rows as they were before the pass: the step never writes one. */
let fileRowsBefore: Array<Record<string, unknown>>;
/** Each link's meta, as the step's writes leave it. */
let metaStore: Map<string, { refiledFromFolder: string | null }>;
/** Links each store already holds, by content hash (the by-hash lookup). */
let storeHashes: Array<{ id: string; mountPointId: string; sha256: string; relativePath: string; fileName: string }>;
let repos: any;

function makeRepos() {
  return {
    docMountFileLinks: {
      findByIdWithContent: jest.fn(async (id: string) => (liveLinks.has(id)
        ? { id, fileId: `content-of-${id}`, mountPointId: 'mp-uploads', relativePath: `recovered/${id}.webp`, description: '' }
        : null)),
      update: jest.fn(async (id: string, patch: Record<string, unknown>) => ({ id, ...patch })),
      findInStoreBySha256: jest.fn(async (mountPointId: string, hashes: string[]) =>
        storeHashes
          .filter(l => l.mountPointId === mountPointId && hashes.includes(l.sha256))
          .map(l => ({ ...l, fileId: `content-of-${l.id}`, originalFileName: l.fileName, createdAt: '2026-01-01T00:00:00.000Z' }))),
    },
    docMountBlobs: {
      findByFileId: jest.fn(async (fileId: string) => ({ id: `blob-of-${fileId}`, fileId, storedMimeType: 'image/webp', sizeBytes: 7, sha256: 'b'.repeat(64) })),
    },
    // A filed row's meta beside its link (refactor 4.17 Phase 7).
    docMountLinkMeta: {
      addLinkMeta: jest.fn(async (linkId: string) => {
        if (metaStore.has(linkId)) return { meta: 0, subjects: 0 };
        metaStore.set(linkId, { refiledFromFolder: null });
        return { meta: 1, subjects: 0 };
      }),
      findByLinkIds: jest.fn(async (ids: string[]) =>
        new Map(ids.filter(id => metaStore.has(id)).map(id => [id, { linkId: id, ...metaStore.get(id)! }]))),
      addSubject: jest.fn(async () => true),
      setRefiledFromFolder: jest.fn(async (linkId: string, folder: string) => {
        const meta = metaStore.get(linkId);
        if (meta) meta.refiledFromFolder = folder;
        return !!meta;
      }),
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
      readEveryRaw: jest.fn(async () => ({ rows: projects.map(p => ({ id: p.id })), skipped: skippedProjects.filter(s => s.reason === 'invalid') })),
      readEvery: jest.fn(async () => ({ rows: projects.map(p => ({ ...p })), skipped: skippedProjects })),
      update: jest.fn(async (id: string, patch: Record<string, string>) => {
        const project = projects.find(p => p.id === id)!;
        Object.assign(project, patch);
        return project;
      }),
    },
    docMountPoints: {
      readEvery: jest.fn(async () => ({ rows: STORES, skipped: skippedStores })),
    },
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  flagDone = false;
  sweepArchiveDone = false;
  // From the migration: file-old was re-addressed to link-old.
  aliasStore = new Map([['file-old', 'link-old']]);
  liveLinks = new Set(['link-old', 'link-x']);
  projects = [{ id: 'project-1', storyBackgroundImageId: 'file-old', staticBackgroundImageId: 'link-x' }];
  skippedProjects = [];
  skippedStores = [];
  inventory = new Map([[STORE, [{ id: 'item-1', imageFileId: 'file-old' }, { id: 'item-2', imageFileId: 'link-x' }, { id: 'item-3', imageFileId: null }]]]);

  storeHashes = [];
  metaStore = new Map();
  jest.mocked(isMigrationRecordedIn).mockReturnValue(true);
  jest.mocked(findSweepArchivedKey).mockReturnValue(null);
  jest.mocked(resolveProjectUploadTarget).mockResolvedValue({ ok: true, target: { mountPointId: STORE, mountPointName: 'Project Files' } });
  fileRows = [
    { id: 'file-disk', storageKey: 'file-disk/scan.png', category: 'IMAGE', originalFilename: 'scan.png', mimeType: 'image/png', size: 99, sha256: 'c'.repeat(64), projectId: null, folderPath: '/', fileStatus: 'ok' },
    // A stray (loose bytes nothing filed): the stray-file tool's, never filed here.
    { id: 'file-stray', storageKey: 'dropped/by-hand.png', category: 'IMAGE', originalFilename: 'by-hand.png', mimeType: 'image/png', projectId: null, folderPath: '/', fileStatus: 'orphaned' },
    { id: 'file-disk-gone', storageKey: 'file-disk-gone/lost.png', category: 'IMAGE', originalFilename: 'lost.png', mimeType: 'image/png', projectId: null, folderPath: '/' },
    { id: 'file-archive', storageKey: 'file-archive/character-archive.qtap', category: 'ARCHIVE', originalFilename: 'a.qtap', mimeType: 'application/octet-stream' },
    { id: 'file-stored', storageKey: 'mount-blob:mp-uploads:blob-1', category: 'IMAGE', originalFilename: 'x.webp', mimeType: 'image/webp' },
  ];
  fileRowsBefore = fileRows.map(row => ({ ...row }));
  jest.mocked(readLiveLegacyFileRows).mockImplementation(() => ({ rows: fileRows.map(row => ({ ...row })) as never, repaired: 0, malformed: 0 }));

  mainDb = new Database(':memory:');
  mainDb.exec(`CREATE TABLE chats ("id" TEXT PRIMARY KEY, "storyBackgroundImageId" TEXT)`);
  mainDb.exec(`CREATE TABLE characters ("id" TEXT PRIMARY KEY, "defaultImageId" TEXT)`);
  mainDb.prepare('INSERT INTO chats VALUES (?, ?)').run('chat-1', 'file-disk');
  mainDb.prepare('INSERT INTO chats VALUES (?, ?)').run('chat-2', 'file-disk-gone');
  jest.mocked(requireMainDb).mockReturnValue(mainDb);
  jest.mocked(readLiveMountBlobFileRows).mockImplementation((opts = {}) => readMountBlobFileRows(mainDb, undefined, opts));

  repos = makeRepos();
  jest.mocked(getRepositories).mockReturnValue(repos);

  jest.mocked(classifyMountOrThrow).mockImplementation(async (id: string) =>
    id === VAULT_ARCHIVED
      ? storeOwner({ scope: 'character', ownerId: 'char-archived', ownerName: 'Tomb', archived: true })
      : storeOwner({ scope: 'project', ownerId: 'project-1', ownerName: 'Project', archived: false }));

  // Loose bytes by storage key; `file-disk-gone`'s are gone.
  jest.mocked(fileStorageManager.readRawOrThrow).mockImplementation(async (storageKey: string) => {
    const row = fileRows.find(r => r.storageKey === storageKey);
    if (!row || row.id === 'file-disk-gone') return null;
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

  it('an unreadable file is an error, not "no bytes": the retarget stays undone so the files table is not dropped', async () => {
    jest.mocked(fileStorageManager.readRawOrThrow).mockImplementation(async (storageKey: string) => {
      const row = fileRows.find(r => r.storageKey === storageKey);
      if (row?.id === 'file-disk') throw new Error("Failed to download file: EACCES: permission denied");
      if (!row || row.id === 'file-disk-gone') return null;
      return Buffer.from(`bytes of ${row.id}`);
    });

    const result = await settleLegacyFileReferences();

    expect(writeLibraryFileBytes).not.toHaveBeenCalled();
    expect(aliasStore.has('file-disk')).toBe(false);
    expect(mainDb.prepare('SELECT storyBackgroundImageId AS v FROM chats WHERE id = ?').get('chat-1')).toEqual({ v: 'file-disk' });
    expect(result).toMatchObject({ filed: 0, noBytes: 1, done: false });
    expect(result.errors).toBeGreaterThan(0);
  });

  it('writes no row, and leaves a stray to the stray-file tool (refactor 4.17 Phase 11)', async () => {
    await settleLegacyFileReferences();
    // The alias is the memo; the rows are read, never written.
    expect(fileRows).toEqual(fileRowsBefore);
    expect(fileStorageManager.readRawOrThrow).not.toHaveBeenCalledWith('dropped/by-hand.png');
    expect(aliasStore.has('file-stray')).toBe(false);
  });

  it('moves the facts only the row held onto the link: caption and the folder a recovered/ file was filed under', async () => {
    Object.assign(fileRows[0], { source: 'GENERATED', description: 'a scan of the ship\'s manifest', folderPath: '/story-backgrounds/' });

    await settleLegacyFileReferences();

    expect(repos.docMountFileLinks.update).toHaveBeenCalledWith('link-recovered', expect.objectContaining({ description: 'a scan of the ship\'s manifest' }));
    expect(repos.docMountLinkMeta.setRefiledFromFolder).toHaveBeenCalledWith('link-recovered', '/story-backgrounds/');
    expect(metaStore.get('link-recovered')).toEqual({ refiledFromFolder: '/story-backgrounds/' });
    // Filed into Uploads: the row named no project, so no project subject.
    expect(repos.docMountLinkMeta.addSubject).not.toHaveBeenCalled();
  });

  it('gives the filed link the row\'s meta and subjects, keeping meta the link has (refactor 4.17 Phase 7)', async () => {
    const [tag, chat] = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'];
    Object.assign(fileRows[0], { source: 'UPLOADED', width: 640, height: 480, tags: [tag], linkedTo: [chat] });

    await settleLegacyFileReferences();

    expect(repos.docMountLinkMeta.addLinkMeta).toHaveBeenCalledTimes(1);
    expect(repos.docMountLinkMeta.addLinkMeta).toHaveBeenCalledWith('link-recovered', {
      meta: expect.objectContaining({ category: 'IMAGE', source: 'UPLOADED', width: 640, height: 480, tags: [tag] }),
      subjects: [chat],
    });
  });

  it('a pass cut off after the alias gives the link what it lacks next boot, without filing a second copy', async () => {
    aliasStore.set('file-disk', 'link-recovered');
    liveLinks.add('link-recovered');
    Object.assign(fileRows[0], { source: 'UPLOADED', description: 'a caption the cut-off pass never moved' });

    const result = await settleLegacyFileReferences();

    expect(writeLibraryFileBytes).not.toHaveBeenCalled();
    expect(result).toMatchObject({ filed: 0, alreadyFiled: 1, errors: 0, done: true });
    expect(repos.docMountLinkMeta.addLinkMeta).toHaveBeenCalledWith('link-recovered', expect.anything());
    expect(repos.docMountFileLinks.update).toHaveBeenCalledWith('link-recovered', expect.objectContaining({ description: 'a caption the cut-off pass never moved' }));
    expect(fileRows[0]).toMatchObject({ projectId: null, storageKey: 'file-disk/scan.png' });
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

  it('records the step as done after a clean pass, and a boot after that reads only the retired rows', async () => {
    expect((await settleLegacyFileReferences()).done).toBe(true);
    expect(markFileReferenceRetargetDone).toHaveBeenCalledTimes(1);
    jest.clearAllMocks();

    const second = await settleLegacyFileReferences();

    expect(second).toMatchObject({ alreadyDone: true, done: false });
    expect(getRepositories).not.toHaveBeenCalled();
    expect(writeLibraryFileBytes).not.toHaveBeenCalled();
    expect(markFileReferenceRetargetDone).not.toHaveBeenCalled();
  });

  describe('bytes a 4.4 sweep archived (#721)', () => {
    const ARCHIVED = '_general/_uploads_archive/lost.png';
    /** `file-disk-gone`'s bytes are in the sweep archive, not at its key. */
    function archiveTheGoneFile(rowId = 'file-disk-gone') {
      jest.mocked(findSweepArchivedKey).mockImplementation((_dir, key) =>
        (key && key === fileRows.find(r => r.id === rowId)?.storageKey ? ARCHIVED : null));
      const read = jest.mocked(fileStorageManager.readRawOrThrow).getMockImplementation()!;
      const ownKey = fileRows.find(r => r.id === rowId)?.storageKey;
      jest.mocked(fileStorageManager.readRawOrThrow).mockImplementation(async (storageKey: string) => {
        if (storageKey === ARCHIVED) return Buffer.from('archived bytes');
        return storageKey === ownKey ? null : read(storageKey);
      });
    }

    it('files the row from the archive, aliases it and rewrites its references', async () => {
      withoutStrays();
      archiveTheGoneFile();
      let n = 0;
      jest.mocked(writeLibraryFileBytes).mockImplementation(async () => {
        const linkId = `link-recovered-${++n}`;
        liveLinks.add(linkId);
        return { storageKey: `mount-blob:mp-uploads:blob-${n}`, storedMimeType: 'image/webp', sizeBytes: 10, sha256: 'a'.repeat(64), linkId };
      });

      const result = await settleLegacyFileReferences();

      expect(writeLibraryFileBytes).toHaveBeenCalledWith(expect.objectContaining({
        filename: 'lost.png', content: Buffer.from('archived bytes'), subfolder: 'recovered',
      }));
      const linkId = aliasStore.get('file-disk-gone');
      expect(linkId).toBeDefined();
      expect(mainDb.prepare('SELECT storyBackgroundImageId AS v FROM chats WHERE id = ?').get('chat-2')).toEqual({ v: linkId });
      expect(result).toMatchObject({ filed: 2, noBytes: 0, recoveredFromArchive: 1, archivedNotFiled: 0, errors: 0, done: true });
      expect(startupState.addMigrationWarning).not.toHaveBeenCalled();
    });

    it('files a stray from the archive even when nothing references it', async () => {
      archiveTheGoneFile('file-stray');

      const result = await settleLegacyFileReferences();

      expect(aliasStore.has('file-stray')).toBe(true);
      expect(result).toMatchObject({ recoveredFromArchive: 1, straysLeft: 0 });
    });

    it('runs one more pass on an instance that had already finished, filing only the archived row, then stops', async () => {
      withoutStrays();
      flagDone = true;
      archiveTheGoneFile();

      const first = await settleLegacyFileReferences();

      expect(first).toMatchObject({ alreadyDone: false, filed: 1, recoveredFromArchive: 1, done: true });
      expect(aliasStore.has('file-disk-gone')).toBe(true);
      // `file-disk` has no link: the finished step filed it and the user has
      // deleted it since. The archive pass does not bring it back.
      expect(aliasStore.has('file-disk')).toBe(false);
      expect(writeLibraryFileBytes).toHaveBeenCalledTimes(1);
      expect(sweepArchiveDone).toBe(true);
      jest.mocked(writeLibraryFileBytes).mockClear();

      // The row now has a live link, so the finished step has nothing left.
      const second = await settleLegacyFileReferences();

      expect(second).toMatchObject({ alreadyDone: true });
      expect(writeLibraryFileBytes).not.toHaveBeenCalled();
    });

    it('records the archive pass at once on a finished instance with nothing in a sweep archive', async () => {
      flagDone = true;

      const result = await settleLegacyFileReferences();

      expect(result).toMatchObject({ alreadyDone: true });
      expect(sweepArchiveDone).toBe(true);
      expect(writeLibraryFileBytes).not.toHaveBeenCalled();
    });

    it('a recovered file the user deletes is not filed again at the next start', async () => {
      withoutStrays();
      archiveTheGoneFile();
      let n = 0;
      jest.mocked(writeLibraryFileBytes).mockImplementation(async () => {
        const linkId = `link-recovered-${++n}`;
        liveLinks.add(linkId);
        return { storageKey: `mount-blob:mp-uploads:blob-${n}`, storedMimeType: 'image/webp', sizeBytes: 10, sha256: 'a'.repeat(64), linkId };
      });
      expect(await settleLegacyFileReferences()).toMatchObject({ recoveredFromArchive: 1, done: true });
      expect(sweepArchiveDone).toBe(true);

      // Deleting a file takes its link and the link's aliases.
      for (const row of ['file-disk-gone', 'file-disk']) {
        liveLinks.delete(aliasStore.get(row)!);
        aliasStore.delete(row);
      }
      jest.mocked(writeLibraryFileBytes).mockClear();

      expect(await settleLegacyFileReferences()).toMatchObject({ alreadyDone: true });
      expect(writeLibraryFileBytes).not.toHaveBeenCalled();
      expect(aliasStore.has('file-disk-gone')).toBe(false);
      expect(aliasStore.has('file-disk')).toBe(false);
    });

    it('warns the user when an archived file cannot be filed, and leaves the step unfinished', async () => {
      withoutStrays();
      archiveTheGoneFile();
      jest.mocked(writeLibraryFileBytes).mockImplementation(async (input: { filename: string }) => {
        if (input.filename === 'lost.png') throw new Error('store is being converted');
        liveLinks.add('link-recovered');
        return { storageKey: 'mount-blob:mp-uploads:blob-new', storedMimeType: 'image/webp', sizeBytes: 10, sha256: 'a'.repeat(64), linkId: 'link-recovered' };
      });

      const result = await settleLegacyFileReferences();

      expect(result).toMatchObject({ archivedNotFiled: 1, done: false });
      expect(sweepArchiveDone).toBe(false);
      expect(startupState.addMigrationWarning).toHaveBeenCalledWith(expect.stringContaining('1 older file(s)'));
    });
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
    // Filed into Uploads, the project is dropped: no project subject.
    expect(repos.docMountLinkMeta.addSubject).not.toHaveBeenCalled();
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
    // The row's project becomes a subject of the link; a project's store keeps its folder, so no re-filed folder.
    expect(repos.docMountLinkMeta.addSubject).toHaveBeenCalledWith('link-recovered', 'project-1');
    expect(repos.docMountLinkMeta.setRefiledFromFolder).not.toHaveBeenCalled();
  });

  it('a write that throws (a cure a retry could bring) leaves the step unfinished', async () => {
    jest.mocked(writeLibraryFileBytes).mockRejectedValueOnce(new Error('the store is being converted'));

    const result = await settleLegacyFileReferences();

    expect(result).toMatchObject({ filed: 0, errors: 1, done: false });
    expect(mainDb.prepare('SELECT storyBackgroundImageId AS v FROM chats WHERE id = ?').get('chat-1')).toEqual({ v: 'file-disk' });
  });

  it('a row whose bytes are missing from disk names nothing and does not hold the step open', async () => {
    jest.mocked(fileStorageManager.readRawOrThrow).mockResolvedValue(null);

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
    expect(fileRows).toEqual(fileRowsBefore);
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

    expect(fileStorageManager.readRawOrThrow).toHaveBeenCalledWith('dropped/by-hand.png');
    expect(fileStorageManager.readRawOrThrow).not.toHaveBeenCalledWith('dropped/other.png');
    expect(mainDb.prepare('SELECT defaultImageId AS v FROM characters').get()).toEqual({ v: 'link-recovered' });
    expect(result).toMatchObject({ straysLeft: 1, done: true });
  });

  it('a stray an item picture names is filed too', async () => {
    inventory.get(STORE)!.push({ id: 'item-4', imageFileId: 'file-stray' });
    const result = await settleLegacyFileReferences();
    expect(fileStorageManager.readRawOrThrow).toHaveBeenCalledWith('dropped/by-hand.png');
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

  it('a store list that cannot be read leaves the step unfinished', async () => {
    const failing = fakeRepositories();
    failing.failReads('docMountPoints', 'readEvery');
    repos.docMountPoints = failing.container.docMountPoints;
    const result = await settleLegacyFileReferences();
    expect(result).toMatchObject({ done: false });
    expect(result.errors).toBeGreaterThan(0);
  });

  it('a project whose store cannot be read leaves the step unfinished', async () => {
    skippedProjects = [{ id: 'project-broken', reason: 'store-unreadable', issues: ['PROJECT_STORE_UNAVAILABLE'] }];

    const result = await settleLegacyFileReferences();

    expect(result).toMatchObject({ errors: 1, done: false });
  });

  it('a project whose row is damaged leaves the step unfinished (S1.P10)', async () => {
    skippedProjects = [{ id: 'project-damaged', reason: 'invalid', issues: ['name: Too small'] }];

    const result = await settleLegacyFileReferences();

    expect(result).toMatchObject({ errors: 1, done: false });
    expect(markFileReferenceRetargetDone).not.toHaveBeenCalled();
  });

  it('a file of a project whose row is damaged waits, and is not filed into Uploads (S1.P10)', async () => {
    withoutStrays();
    Object.assign(fileRows[0], { projectId: 'project-damaged', folderPath: '/scans' });
    skippedProjects = [{ id: 'project-damaged', reason: 'invalid', issues: ['name: Too small'] }];

    const result = await settleLegacyFileReferences();

    expect(writeLibraryFileBytes).not.toHaveBeenCalled();
    expect(aliasStore.has('file-disk')).toBe(false);
    expect(result.done).toBe(false);
  });

  it('a store whose row is damaged leaves the step unfinished (S1.P10)', async () => {
    skippedStores = [{ id: 'mp-damaged', reason: 'invalid', issues: ['storeType: Invalid option'] }];

    const result = await settleLegacyFileReferences();

    expect(result).toMatchObject({ errors: 1, done: false });
  });
});

describe('readdressRehydratedVault (refactor 4.17 Phase 5)', () => {
  beforeEach(() => {
    // The boot step left this tombstone's vault alone; the character is live again now.
    inventory.set(VAULT_ARCHIVED, [
      { id: 'kept-1', imageFileId: 'file-old' },
      { id: 'kept-2', imageFileId: 'file-never-aliased' },
      { id: 'kept-3', imageFileId: 'link-x' },
    ]);
    repos.characters = {
      findById: jest.fn(async (id: string) => (id === 'char-archived' ? { id, characterDocumentMountPointId: VAULT_ARCHIVED } : null)),
    };
  });

  it("rewrites the vault's item pictures through the aliases and leaves an id with no alias as it is", async () => {
    const result = await readdressRehydratedVault('char-archived', repos);

    expect(result).toEqual({ itemsUpdated: 1, warning: null });
    expect(inventory.get(VAULT_ARCHIVED)).toEqual([
      { id: 'kept-1', imageFileId: 'link-old' },
      { id: 'kept-2', imageFileId: 'file-never-aliased' },
      { id: 'kept-3', imageFileId: 'link-x' },
    ]);
    // Only that vault: another store's items and the project backgrounds wait for their own doors.
    expect(inventory.get(STORE)?.[0]).toEqual({ id: 'item-1', imageFileId: 'file-old' });
    expect(projects[0].storyBackgroundImageId).toBe('file-old');
    expect(repos.projects.update).not.toHaveBeenCalled();
  });

  it('answers a warning, never a throw, when the rewrite fails', async () => {
    repos.docMountLinkAliases.findAllWithLiveLink.mockRejectedValue(new Error('mount index unreadable'));

    const result = await readdressRehydratedVault('char-archived', repos);

    expect(result.itemsUpdated).toBe(0);
    expect(result.warning).toMatch(/could not be re-addressed/);
    expect(inventory.get(VAULT_ARCHIVED)?.[0]).toEqual({ id: 'kept-1', imageFileId: 'file-old' });
  });

  it('does nothing for a character with no vault', async () => {
    repos.characters.findById.mockResolvedValue({ id: 'char-plain', characterDocumentMountPointId: null });
    expect(await readdressRehydratedVault('char-plain', repos)).toEqual({ itemsUpdated: 0, warning: null });
    expect(repos.docMountLinkAliases.findAllWithLiveLink).not.toHaveBeenCalled();
  });
});

describe('readdressRehydratedVault: a Disguises portrait pruned at an archive made before Phase 4', () => {
  let mountDb: any;
  let disguises: Item[];

  beforeEach(() => {
    // The prune took `Disguises/` links; the migration then found no link for the
    // row and wrote no alias. The rehydrate's bundle import put the link, its
    // content and its blob back at their preserved ids; the `files` row never left.
    mountDb = new Database(':memory:');
    mountDb.exec(`
      CREATE TABLE "doc_mount_blobs" ("id" TEXT PRIMARY KEY, "fileId" TEXT NOT NULL);
      CREATE TABLE "doc_mount_file_links" (
        "id" TEXT PRIMARY KEY, "fileId" TEXT NOT NULL, "mountPointId" TEXT NOT NULL, "relativePath" TEXT NOT NULL,
        "fileName" TEXT NOT NULL, "originalFileName" TEXT, "createdAt" TEXT NOT NULL
      );
    `);
    ensureDocMountLinkAliasesTable(mountDb);
    mountDb.prepare('INSERT INTO doc_mount_blobs VALUES (?, ?)').run('blob-dg', 'content-dg');
    mountDb.prepare('INSERT INTO doc_mount_file_links VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'link-dg', 'content-dg', VAULT_ARCHIVED, 'Disguises/images/dg-1/mask.webp', 'mask.webp', 'mask.webp', '2026-03-01T00:00:00.000Z');
    (global as Record<string, unknown>).__testMountDb = mountDb;

    mainDb.exec(`CREATE TABLE files ("id" TEXT PRIMARY KEY, "originalFilename" TEXT, "storageKey" TEXT, "mountLinkId" TEXT, "createdAt" TEXT)`);
    mainDb.exec(`CREATE TABLE chat_disguise_timeline ("id" TEXT PRIMARY KEY, "snapshot" TEXT)`);
    mainDb.prepare('INSERT INTO files VALUES (?, ?, ?, ?, ?)').run(
      'file-dg', 'mask.webp', `mount-blob:${VAULT_ARCHIVED}:blob-dg`, null, '2026-03-01T00:00:00.000Z');
    // A row of another store is not this vault's to alias.
    mainDb.prepare('INSERT INTO files VALUES (?, ?, ?, ?, ?)').run(
      'file-elsewhere', 'other.webp', 'mount-blob:mp-elsewhere:blob-dg', null, '2026-03-01T00:00:00.000Z');
    mainDb.prepare('INSERT INTO chat_disguise_timeline VALUES (?, ?)').run('dg-tl-1', JSON.stringify({ portraitImageId: 'file-dg' }));

    // The aliases written land in the table the planner reads and in the live set.
    repos.docMountLinkAliases.addAliases.mockImplementation(async (rows: Array<{ legacyFileId: string; linkId: string; matchedBy: string }>) => {
      let added = 0;
      for (const row of rows) {
        added += mountDb.prepare('INSERT OR IGNORE INTO doc_mount_link_aliases VALUES (?, ?, ?, ?)')
          .run(row.legacyFileId, row.linkId, row.matchedBy, '2026-12-10T00:00:00.000Z').changes;
        aliasStore.set(row.legacyFileId, row.linkId);
      }
      return added;
    });
    liveLinks.add('link-dg');

    disguises = [{ id: 'dg-1', imageFileId: 'file-dg' }];
    jest.mocked(readMountDisguises).mockImplementation(async (mount: { mountPointId: string }) =>
      (mount.mountPointId === VAULT_ARCHIVED ? disguises.map(d => ({ ...d })) : []) as never);
    jest.mocked(updateDisguisesManyInMount).mockImplementation((async (
      _mount: unknown,
      patches: Array<{ id: string; patch: Partial<Item> }>,
      opts: { guard?: (records: Item[]) => void } = {},
    ) => {
      opts.guard?.(disguises);
      for (const { id, patch } of patches) Object.assign(disguises.find(d => d.id === id)!, patch);
      return patches.map(p => disguises.find(d => d.id === p.id));
    }) as never);
    jest.mocked(readMountInventory).mockResolvedValue([] as never);

    repos.characters = {
      findById: jest.fn(async () => ({ id: 'char-archived', characterDocumentMountPointId: VAULT_ARCHIVED })),
    };
  });

  afterEach(() => {
    (global as Record<string, unknown>).__testMountDb = undefined;
    mountDb.close();
  });

  it("plans the row's alias, then the disguise and its ledger portrait end on the link", async () => {
    const result = await readdressRehydratedVault('char-archived', repos);

    expect(result).toEqual({ itemsUpdated: 1, warning: null });
    expect(repos.docMountLinkAliases.addAliases).toHaveBeenCalledWith([
      { legacyFileId: 'file-dg', linkId: 'link-dg', matchedBy: 'inferred' },
    ]);
    expect(disguises).toEqual([{ id: 'dg-1', imageFileId: 'link-dg' }]);
    expect(JSON.parse(mainDb.prepare('SELECT snapshot FROM chat_disguise_timeline').get().snapshot).portraitImageId).toBe('link-dg');
    // The match is a guess: the row records nothing.
    expect(mainDb.prepare('SELECT mountLinkId FROM files WHERE id = ?').get('file-dg').mountLinkId).toBeNull();
  });
});

describe('readdressRehydratedVault after the files table is gone (refactor 4.17 Phase 11)', () => {
  let mountDb: any;

  beforeEach(() => {
    // The prune took the vault's `Atlas/` link; the bundle import put it back.
    // No `files` table any more: the row travels in the bundle's sidecar.
    mountDb = new Database(':memory:');
    mountDb.exec(`
      CREATE TABLE "doc_mount_blobs" ("id" TEXT PRIMARY KEY, "fileId" TEXT NOT NULL);
      CREATE TABLE "doc_mount_file_links" (
        "id" TEXT PRIMARY KEY, "fileId" TEXT NOT NULL, "mountPointId" TEXT NOT NULL, "relativePath" TEXT NOT NULL,
        "fileName" TEXT NOT NULL, "originalFileName" TEXT, "createdAt" TEXT NOT NULL
      );
    `);
    ensureDocMountLinkAliasesTable(mountDb);
    mountDb.prepare('INSERT INTO doc_mount_blobs VALUES (?, ?)').run('blob-map', 'content-map');
    mountDb.prepare('INSERT INTO doc_mount_file_links VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'link-map', 'content-map', VAULT_ARCHIVED, 'Atlas/images/at-1/map.webp', 'map.webp', 'map.webp', '2026-03-01T00:00:00.000Z');
    (global as Record<string, unknown>).__testMountDb = mountDb;
    liveLinks.add('link-map');
    liveLinks.add('link-recorded');
    // A `recorded` alias the drop wrote for a link the bundle has put back.
    aliasStore.set('file-recorded', 'link-recorded');
    mainDb.prepare('INSERT INTO characters VALUES (?, ?)').run('char-archived', 'file-recorded');

    (global as Record<string, unknown>).__testSidecar = {
      id: 'bundle-1',
      legacyFileRows: [
        { id: 'file-map', storageKey: `mount-blob:${VAULT_ARCHIVED}:blob-map`, mountLinkId: null, originalFilename: 'map.webp',
          createdAt: '2026-03-01T00:00:00.000Z', category: 'IMAGE', source: 'UPLOADED', description: 'the old coast road' },
        // Another store's row is not this vault's.
        { id: 'file-elsewhere', storageKey: 'mount-blob:mp-elsewhere:blob-map', originalFilename: 'x.webp', createdAt: '2026-03-01T00:00:00.000Z' },
      ],
    };
    mainDb.exec(`CREATE TABLE chat_disguise_timeline ("id" TEXT PRIMARY KEY, "snapshot" TEXT)`);
    repos.docMountLinkAliases.addAliases.mockImplementation(async (rows: Array<{ legacyFileId: string; linkId: string; matchedBy: string }>) => {
      let added = 0;
      for (const row of rows) {
        added += mountDb.prepare('INSERT OR IGNORE INTO doc_mount_link_aliases VALUES (?, ?, ?, ?)')
          .run(row.legacyFileId, row.linkId, row.matchedBy, '2026-12-13T00:00:00.000Z').changes;
        aliasStore.set(row.legacyFileId, row.linkId);
      }
      return added;
    });
    jest.mocked(readMountInventory).mockResolvedValue([] as never);
    repos.characters = {
      findById: jest.fn(async () => ({ id: 'char-archived', characterDocumentMountPointId: VAULT_ARCHIVED })),
    };
    repos.projects.findById = jest.fn(async () => null);
  });

  afterEach(() => {
    (global as Record<string, unknown>).__testMountDb = undefined;
    (global as Record<string, unknown>).__testSidecar = undefined;
    mountDb.close();
  });

  it('plans a carried row\'s alias from the sidecar and moves its caption onto the link', async () => {
    const result = await readdressRehydratedVault('char-archived', repos, { archiveBundleFileId: 'bundle-1' });
    expect(result.warning).toBeNull();
    expect(repos.docMountLinkAliases.addAliases).toHaveBeenCalledWith([
      { legacyFileId: 'file-map', linkId: 'link-map', matchedBy: 'inferred' },
    ]);
    expect(repos.docMountFileLinks.update).toHaveBeenCalledWith('link-map', expect.objectContaining({ description: 'the old coast road' }));
  });

  it('rewrites the main database through every live alias, the drop\'s recorded ones included', async () => {
    await readdressRehydratedVault('char-archived', repos, { archiveBundleFileId: 'bundle-1' });
    expect(mainDb.prepare('SELECT defaultImageId FROM characters WHERE id = ?').get('char-archived').defaultImageId).toBe('link-recorded');
  });

  it('does nothing with the sidecar when no bundle id is given', async () => {
    await readdressRehydratedVault('char-archived', repos);
    expect(repos.docMountLinkAliases.addAliases).not.toHaveBeenCalled();
    // The live aliases still apply.
    expect(mainDb.prepare('SELECT defaultImageId FROM characters WHERE id = ?').get('char-archived').defaultImageId).toBe('link-recorded');
  });
});
