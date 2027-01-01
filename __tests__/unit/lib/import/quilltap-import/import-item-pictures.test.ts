/**
 * Item pictures on import (refactor 4.17 file identity spec §5.9, Phase 10):
 * an Inventory, Atlas or Disguises item filed in a store the import wrote
 * names its picture by the bundle's id; `repointImportedItemPictures` points
 * it at the link that picture landed at (`idMaps.storedFiles`), through each
 * family's own write door. A store the import skipped is the instance's own
 * and is left alone, and an id the map does not cover keeps its value.
 *
 * Guards:
 *   - lib/import/quilltap-import/import-item-pictures.ts
 *   - lib/startup/settle-legacy-file-references.ts (`rewriteStoreHeldReferences`, `stores` scope)
 */

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));
jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  logger.child = jest.fn(() => logger);
  return { logger };
});
jest.mock('@/lib/instance-settings', () => ({
  isFileReferenceRetargetDone: jest.fn(async () => true),
  markFileReferenceRetargetDone: jest.fn(),
  getGeneralMountPointId: jest.fn(async () => 'mp-general'),
}));
jest.mock('@/migrations/lib/ledger-read', () => ({ isMigrationRecordedIn: jest.fn(() => true) }));
jest.mock('@/lib/file-storage/project-store-bridge', () => ({ resolveProjectUploadTarget: jest.fn() }));
jest.mock('@/lib/mount-index/normalize-blob-image', () => ({ transcodeBlobForStore: jest.fn() }));
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }));
jest.mock('@/lib/database/backends/sqlite/mount-index-client', () => ({
  getRawMountIndexDatabase: jest.fn(() => null),
  isMountIndexDegraded: jest.fn(() => true),
}));
jest.mock('@/lib/database/repositories/main-db', () => ({ requireMainDb: jest.fn() }));
jest.mock('@/lib/mount-index/reach', () => ({ classifyMountOrThrow: jest.fn() }));
jest.mock('@/lib/file-storage/manager', () => ({ fileStorageManager: { downloadFile: jest.fn() } }));
jest.mock('@/lib/file-storage/library-file-writer', () => ({ writeLibraryFileBytes: jest.fn() }));
jest.mock('@/lib/file-storage/user-uploads-bridge', () => ({
  writeUserUploadToMountStore: jest.fn(),
  getUserUploadsStore: jest.fn(async () => ({ mountPointId: 'mp-uploads', mountPointName: 'Quilltap Uploads' })),
}));
jest.mock('@/lib/files/thumbnail-utils', () => ({ canGenerateThumbnail: jest.fn(), cleanupThumbnails: jest.fn() }));
jest.mock('@/lib/wardrobe/vault-writes', () => ({ readMountItems: jest.fn(async () => []), updateManyInMount: jest.fn(async () => []) }));
jest.mock('@/lib/inventory/vault-writes', () => ({ readMountInventory: jest.fn(), updateInventoryManyInMount: jest.fn() }));
jest.mock('@/lib/atlas/vault-writes', () => ({ readMountAtlas: jest.fn(), updateAtlasManyInMount: jest.fn() }));
jest.mock('@/lib/disguises/vault-writes', () => ({ readMountDisguises: jest.fn(), updateDisguisesManyInMount: jest.fn() }));

import { repointImportedItemPictures } from '@/lib/import/quilltap-import/import-item-pictures';
import { createIdMappingState } from '@/lib/import/quilltap-import/types';
import { getRepositories } from '@/lib/repositories/factory';
import { storeOwner } from '../../../../helpers/store-owner';
import { classifyMountOrThrow } from '@/lib/mount-index/reach';
import { readMountInventory, updateInventoryManyInMount } from '@/lib/inventory/vault-writes';
import { readMountAtlas, updateAtlasManyInMount } from '@/lib/atlas/vault-writes';
import { readMountDisguises, updateDisguisesManyInMount } from '@/lib/disguises/vault-writes';

const IMPORTED_VAULT = 'mp-imported-vault';
const IMPORTED_STORE = 'mp-imported-store';
const OWN_STORE = 'mp-own-store';

interface Item { id: string; imageFileId: string | null }

/** Each family's items, by store, as its folder holds them. */
let folders: Record<'inventory' | 'atlas' | 'disguises', Map<string, Item[]>>;

/** A family's read and its `updateMany`, over `folders`; the guard runs against the folder as it is. */
function wireFamily(
  family: keyof typeof folders,
  read: jest.Mock,
  updateMany: jest.Mock,
) {
  read.mockImplementation(async (mount: { mountPointId: string }) =>
    (folders[family].get(mount.mountPointId) ?? []).map((item) => ({ ...item })));
  updateMany.mockImplementation(async (
    mount: { mountPointId: string },
    patches: Array<{ id: string; patch: Partial<Item> }>,
    opts: { guard?: (records: Item[]) => void } = {},
  ) => {
    const items = folders[family].get(mount.mountPointId) ?? [];
    opts.guard?.(items);
    for (const { id, patch } of patches) Object.assign(items.find((i) => i.id === id)!, patch);
    return patches.map((p) => items.find((i) => i.id === p.id));
  });
}

function importedIdMaps() {
  const idMaps = createIdMappingState();
  // The bundle's vault and store were written; its third store matched one of this instance's and was skipped.
  idMaps.mountPoints.set('bundle-vault', IMPORTED_VAULT);
  idMaps.mountPoints.set('bundle-store', IMPORTED_STORE);
  idMaps.mountPoints.set('bundle-own', OWN_STORE);
  idMaps.writtenRows.add(IMPORTED_VAULT);
  idMaps.writtenRows.add(IMPORTED_STORE);
  // A link whose id was taken here (re-minted), an older bundle's files.id, and a link that kept its id.
  idMaps.storedFiles.set('bundle-link-taken', 'link-minted');
  idMaps.storedFiles.set('bundle-file-row', 'link-from-row');
  idMaps.storedFiles.set('link-kept', 'link-kept');
  return idMaps;
}

beforeEach(() => {
  jest.clearAllMocks();
  folders = {
    inventory: new Map([
      [IMPORTED_STORE, [{ id: 'lantern', imageFileId: 'bundle-link-taken' }, { id: 'rope', imageFileId: 'link-kept' }]],
      // The instance's own store holds the same id as a link of its own: never touched.
      [OWN_STORE, [{ id: 'own-lamp', imageFileId: 'bundle-link-taken' }]],
    ]),
    atlas: new Map([
      [IMPORTED_STORE, [{ id: 'harbour', imageFileId: 'bundle-file-row' }, { id: 'lighthouse', imageFileId: 'never-carried' }]],
    ]),
    disguises: new Map([
      [IMPORTED_VAULT, [{ id: 'harbourmaster', imageFileId: 'bundle-link-taken' }, { id: 'bare', imageFileId: null }]],
    ]),
  };
  wireFamily('inventory', readMountInventory as jest.Mock, updateInventoryManyInMount as jest.Mock);
  wireFamily('atlas', readMountAtlas as jest.Mock, updateAtlasManyInMount as jest.Mock);
  wireFamily('disguises', readMountDisguises as jest.Mock, updateDisguisesManyInMount as jest.Mock);
  (getRepositories as jest.Mock).mockReturnValue({
    docMountPoints: {
      readEvery: jest.fn(async () => ({ rows: [IMPORTED_VAULT, IMPORTED_STORE, OWN_STORE].map((id) => ({ id, mountType: 'database' })), skipped: [] })),
    },
  });
  (classifyMountOrThrow as jest.Mock).mockImplementation(async (id: string) =>
    id === IMPORTED_VAULT
      ? storeOwner({ scope: 'character', ownerId: 'char-imported', ownerName: 'Imported', archived: false })
      : storeOwner({ scope: 'project', ownerId: 'project-1', ownerName: 'Project', archived: false }));
});

describe('repointImportedItemPictures', () => {
  it('points each family\'s items in the stores the import wrote at the links their pictures landed at', async () => {
    const warnings: string[] = [];

    const updated = await repointImportedItemPictures(importedIdMaps(), warnings);

    expect(warnings).toEqual([]);
    expect(updated).toBe(3);
    // Inventory: a re-minted link follows; a link that kept its id stays.
    expect(folders.inventory.get(IMPORTED_STORE)).toEqual([
      { id: 'lantern', imageFileId: 'link-minted' },
      { id: 'rope', imageFileId: 'link-kept' },
    ]);
    // Atlas: an older bundle's files.id becomes its link; an id nothing carried keeps its value.
    expect(folders.atlas.get(IMPORTED_STORE)).toEqual([
      { id: 'harbour', imageFileId: 'link-from-row' },
      { id: 'lighthouse', imageFileId: 'never-carried' },
    ]);
    // Disguises in the imported character's vault.
    expect(folders.disguises.get(IMPORTED_VAULT)).toEqual([
      { id: 'harbourmaster', imageFileId: 'link-minted' },
      { id: 'bare', imageFileId: null },
    ]);
    // The instance's own store is never read or written.
    expect(folders.inventory.get(OWN_STORE)).toEqual([{ id: 'own-lamp', imageFileId: 'bundle-link-taken' }]);
    expect((readMountInventory as jest.Mock).mock.calls.map(([mount]) => mount.mountPointId)).not.toContain(OWN_STORE);
  });

  it('reads nothing when every picture kept its id, or the import wrote no store', async () => {
    const idMaps = createIdMappingState();
    idMaps.mountPoints.set('bundle-store', IMPORTED_STORE);
    idMaps.writtenRows.add(IMPORTED_STORE);
    idMaps.storedFiles.set('link-kept', 'link-kept');
    expect(await repointImportedItemPictures(idMaps, [])).toBe(0);

    const skippedOnly = importedIdMaps();
    skippedOnly.writtenRows.clear();
    expect(await repointImportedItemPictures(skippedOnly, [])).toBe(0);

    expect(readMountInventory).not.toHaveBeenCalled();
    expect(readMountAtlas).not.toHaveBeenCalled();
    expect(readMountDisguises).not.toHaveBeenCalled();
  });

  it('turns a family that fails to save into a warning, and still re-points the others', async () => {
    (updateAtlasManyInMount as jest.Mock).mockRejectedValue(new Error('folder locked'));
    const warnings: string[] = [];

    const updated = await repointImportedItemPictures(importedIdMaps(), warnings);

    expect(updated).toBe(2);
    expect(warnings).toEqual([expect.stringMatching(/could not be pointed at their files/)]);
    expect(folders.disguises.get(IMPORTED_VAULT)?.[0].imageFileId).toBe('link-minted');
  });
});
