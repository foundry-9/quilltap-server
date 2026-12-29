/**
 * Nothing is written into a document store that is not there (refactor 5.1,
 * S15.P19). A shared wardrobe item saved after Quilltap General was deleted got
 * a link and a folder under the deleted store's id, was reported as saved, and
 * was in no list.
 */

import '../../../helpers/real-instance-mocks';

// Nothing here is embedded, and the pass it starts would outlive the suite.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({ enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0) }));

import fs from 'fs';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { getServerSession } from '@/lib/auth/session';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { startupState } from '@/lib/startup/startup-state';
import { storeConsoleAttachment } from '@/lib/console-engine/attachments';
import { ensureDocument } from '@/lib/documents/core';
import { writeAestheticForMount } from '@/lib/image-gen/aesthetic';
import { getGeneralMountPointId } from '@/lib/instance-settings';
import { createInventoryItem } from '@/lib/inventory/item-mutations';
import { resolveInventoryLocation } from '@/lib/inventory/location';
import { createDatabaseFolder, moveDatabaseFile, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { deleteStoreCascade } from '@/lib/mount-index/delete-store-cascade';
import { ensureBuiltInStores } from '@/lib/mount-index/built-in-stores';
import { copyFile, deleteFile, linkFile, moveFile, writeFile } from '@/lib/mount-index/file-ops';
import { copyFolder, createFolder, deleteFolder, moveFolder } from '@/lib/mount-index/folder-ops';
import { ensureFolderPath } from '@/lib/mount-index/folder-paths';
import { writeGeneralState } from '@/lib/mount-index/general-state';
import { resolveVaultFolderMount } from '@/lib/mount-index/item-folder-ops';
import { deleteStore } from '@/lib/mount-index/store-admin';
import { resolveWardrobeLocation } from '@/lib/wardrobe/location';
import { POST as postFolder } from '@/server/routes/v1/mount-points/[id]/folders/route';

let instance: RealInstance;

const main = () => getRawDatabase()!;
const mounts = () => getRawMountIndexDatabase()!;
const pointer = (key: string) =>
  (main().prepare('SELECT "value" FROM "instance_settings" WHERE "key" = ?').get(key) as { value: string } | undefined)?.value;
const count = (sql: string, ...args: unknown[]) => (mounts().prepare(sql).get(...args) as { n: number }).n;
const storeCount = () => count('SELECT COUNT(*) AS n FROM doc_mount_points');
const isThere = (id: string | undefined) => count('SELECT COUNT(*) AS n FROM doc_mount_points WHERE id = ?', id) === 1;
/** Links and folders that name a store with no row. */
const strays = () => ({
  links: mounts().prepare('SELECT relativePath FROM doc_mount_file_links WHERE mountPointId NOT IN (SELECT id FROM doc_mount_points)').all(),
  folders: mounts().prepare('SELECT path FROM doc_mount_folders WHERE mountPointId NOT IN (SELECT id FROM doc_mount_points)').all(),
});
const NONE = { links: [], folders: [] };

const newStore = (name: string) => getRepositories().docMountPoints.create({
  name, basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [], enabled: true,
  lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
  fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
} as never);

const garment = (title: string) => ({ characterId: null, title, types: ['top'], componentItemIds: [] });
const createGarment = (title: string) => getRepositories().wardrobe.create(garment(title) as never);

beforeAll(async () => {
  instance = await startRealInstance('store-gone', { template: true });
  // What a route asks before it runs.
  if (!(await getRepositories().users.findById(SINGLE_USER_ID))) {
    await getRepositories().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  Object.assign(startupState, { areMigrationsComplete: () => true });
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: SINGLE_USER_ID } } as never);
}, 240_000);

beforeEach(async () => {
  for (const table of ['doc_mount_file_links', 'doc_mount_folders']) {
    mounts().prepare(`DELETE FROM ${table} WHERE mountPointId NOT IN (SELECT id FROM doc_mount_points)`).run();
  }
  await ensureBuiltInStores();
});

afterAll(async () => {
  await instance?.stop();
});

describe('deleting a built-in store (L320)', () => {
  it('puts Quilltap General back at once, and a shared wardrobe item goes into it', async () => {
    const former = pointer('generalMountPointId')!;

    const result = await deleteStore(former);

    expect(result.warning).toBeUndefined();
    const general = pointer('generalMountPointId');
    expect(general).not.toBe(former);
    expect(isThere(general)).toBe(true);

    await createGarment('Plum Waistcoat');
    expect(mounts().prepare(`SELECT mountPointId FROM doc_mount_file_links WHERE relativePath = 'Wardrobe/Plum Waistcoat.md'`).all())
      .toEqual([{ mountPointId: general }]);
    expect(strays()).toEqual(NONE);
  });

  it.each(['userUploadsMountPointId', 'lanternBackgroundsMountPointId'])('puts the store %s names back', async (key) => {
    const former = pointer(key)!;
    await deleteStore(former);
    expect(pointer(key)).not.toBe(former);
    expect(isThere(pointer(key))).toBe(true);
  });

  it('deletes the store and says so when it cannot be made again', async () => {
    const former = pointer('generalMountPointId')!;
    const create = jest.spyOn(getRepositories().docMountPoints, 'create').mockRejectedValue(new Error('database is locked'));
    try {
      expect((await deleteStore(former)).warning).toMatch(/built-in document stores.*next start/i);
    } finally {
      create.mockRestore();
    }
    expect(isThere(former)).toBe(false);
  });

  it('makes nothing after deleting any other store', async () => {
    const { id } = await newStore('Harbor Notes');
    const before = storeCount();
    expect(await deleteStore(id)).toEqual({ name: 'Harbor Notes', deleted: expect.objectContaining({ mountPoint: 1 }) });
    expect(storeCount()).toBe(before - 1);
  });
});

describe('a write into a store that is not there (L320)', () => {
  /** Quilltap General's row goes, its pointer stays: a start that could not make it, or an older version's delete. */
  let gone: string;
  beforeEach(() => {
    gone = pointer('generalMountPointId')!;
    deleteStoreCascade(gone);
  });

  const NOT_THERE = /no longer exists|no such store|is not available|no Character Vault or Quilltap General/i;
  const repos = () => getRepositories();

  const WRITES: Array<[string, () => Promise<unknown>]> = [
    ['a shared wardrobe item', () => createGarment('Moss Cape')],
    ['a shared wardrobe item from the Wardrobe view', async () => {
      const now = new Date().toISOString();
      const location = await resolveWardrobeLocation('general', null, repos(), { ensure: true });
      if (!location) throw new Error('Quilltap General is not available');
      return location.create({ ...garment('Moss Cape'), id: crypto.randomUUID(), folder: '', createdAt: now, updatedAt: now } as never);
    }],
    ['a shared wardrobe folder', async () => {
      const location = await resolveWardrobeLocation('general', null, repos());
      if (!location) throw new Error('Quilltap General is not available');
      return location.createFolder('Formal');
    }],
    ['a shared Inventory item', async () => {
      const location = await resolveInventoryLocation('general', null, repos(), { ensure: true });
      if (!location) throw new Error('Quilltap General is not available');
      return createInventoryItem(repos(), location, { title: 'Storm Lantern', kind: 'item' } as never);
    }],
    ['the general state', () => writeGeneralState({ weather: 'fog' })],
    ['a default aesthetic', async () => writeAestheticForMount((await getGeneralMountPointId())!, 'lantern', 'Soft gaslight.')],
    ['a console attachment', () => storeConsoleAttachment({
      folder: 'Brahma', bytes: Buffer.from('The lamps are lit.'), filename: 'lamps.txt', mimeType: 'text/plain', userId: 'u',
    })],
    ['a document in the store root', () => writeDatabaseDocument(gone, 'harbor.md', 'Low tide.')],
    ['a folder', () => createDatabaseFolder(gone, 'Charts')],
    ['a folder made on the way to a write', () => ensureFolderPath(gone, 'Charts/Coastal')],
    ['a document through the document core', () => ensureDocument(
      { mountPointId: gone, relativePath: 'harbor.md', mountType: 'database', scope: 'document_store', absolutePath: '' },
    )],
  ];

  it.each(WRITES)('refuses %s, and leaves no link and no folder', async (_what, write) => {
    const error = await write().then(() => null, (err: Error) => err);
    expect({ error: error?.message, ...strays() }).toEqual({ error: expect.stringMatching(NOT_THERE), ...NONE });
  });

  it('refuses a file moved into it, which stays where it was', async () => {
    const { id } = await newStore('Tide Tables');
    await writeDatabaseDocument(id, 'harbor.md', 'Low tide.');
    await expect(moveDatabaseFile({ mountPointId: id, relativePath: 'harbor.md' }, { mountPointId: gone, relativePath: 'harbor.md' }))
      .rejects.toMatchObject({ code: 'MOUNT_NOT_FOUND' });
    expect(count('SELECT COUNT(*) AS n FROM doc_mount_file_links WHERE mountPointId = ?', id)).toBe(1);
    expect(strays()).toEqual(NONE);
    await deleteStore(id);
  });

  it('refuses a document in a folder store that was deleted, and writes no file', async () => {
    const absolutePath = path.join(instance.baseDir, 'harbor.md');
    await expect(ensureDocument({ mountPointId: gone, relativePath: 'harbor.md', mountType: 'filesystem', scope: 'document_store', absolutePath }))
      .rejects.toThrow(NOT_THERE);
    expect(fs.existsSync(absolutePath)).toBe(false);
  });

  it('has no shared item folder', async () => {
    expect(await resolveVaultFolderMount(null)).toBeNull();
  });
});

describe('a store that could not be read is not a store that is gone (L320)', () => {
  const links = () => count('SELECT COUNT(*) AS n FROM doc_mount_file_links');
  const folders = () => count('SELECT COUNT(*) AS n FROM doc_mount_folders');

  it.each([
    ['a document', () => writeDatabaseDocument(pointer('generalMountPointId')!, 'harbor.md', 'Low tide.')],
    ['a folder', () => createDatabaseFolder(pointer('generalMountPointId')!, 'Charts')],
    ['a shared wardrobe item', () => createGarment('Moss Cape')],
    ['the shared item folder', () => resolveVaultFolderMount(null)],
  ])('fails %s with the read, and writes nothing', async (_what, act) => {
    const before = { links: links(), folders: folders() };
    const mend = instance.breakTable('doc_mount_points');
    try {
      const error = await act().then(() => null, (err: Error) => err);
      expect(error?.message).toMatch(/malformed/);
    } finally {
      mend();
    }
    expect({ links: links(), folders: folders() }).toEqual(before);
  });

  const inGeneral = () => pointer('generalMountPointId')!;
  const files = () => ({ sourceMountPointId: inGeneral(), sourcePath: 'a.md', destMountPointId: inGeneral(), destPath: 'b.md' });
  const folderPaths = () => ({ mountPointId: inGeneral(), fromPath: 'Charts', toPath: 'Maps' });

  it.each<[string, () => Promise<unknown>]>([
    ['a file write', () => writeFile({ mountPointId: inGeneral(), relativePath: 'harbor.md', data: Buffer.from('Low tide.') })],
    ['a file copy', () => copyFile(files())],
    ['a file move', () => moveFile(files())],
    ['a file link', () => linkFile(files())],
    ['a file delete', () => deleteFile({ mountPointId: inGeneral(), relativePath: 'harbor.md' })],
    ['a new folder', () => createFolder({ mountPointId: inGeneral(), relativePath: 'Charts' })],
    ['a folder copy', () => copyFolder(folderPaths())],
    ['a folder move', () => moveFolder(folderPaths())],
    ['a folder delete', () => deleteFolder({ mountPointId: inGeneral(), relativePath: 'Charts' })],
  ])('fails %s in the store browser with the read, not as a missing store', async (_what, act) => {
    const mend = instance.breakTable('doc_mount_points');
    try {
      const error = await act().then(() => null, (err: Error) => err);
      expect(error?.message).toMatch(/malformed/);
    } finally {
      mend();
    }
  });

  it('answers a new folder from the store browser with a fault, not with 404', async () => {
    const id = inGeneral();
    const send = () => postFolder(
      new Request(`http://localhost/api/v1/mount-points/${id}/folders`, { method: 'POST', body: JSON.stringify({ path: 'Charts' }) }),
      { params: Promise.resolve({ id }) },
    );
    const mend = instance.breakTable('doc_mount_points');
    try {
      expect((await send()).status).toBe(500);
    } finally {
      mend();
    }
    expect((await send()).status).toBe(200);
  });

  it('fails the shared item folder when the pointer cannot be read', async () => {
    const mend = instance.breakTable('instance_settings');
    try {
      await expect(resolveVaultFolderMount(null)).rejects.toThrow();
    } finally {
      mend();
    }
  });
});
