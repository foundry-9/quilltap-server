/**
 * The three document stores every instance has: Quilltap General, Quilltap
 * Uploads and Lantern Backgrounds.
 *
 * One-time migrations made them, and a recorded migration never runs again. A
 * wipe removes every store and leaves the pointers, and a restore can bring
 * back an archive that has no such store. {@link ensureBuiltInStores} is the
 * one place outside those migrations that makes them (refactor 5.1, S15.P1).
 * It runs at every start, at the end of Delete All Data, after a person deletes
 * one of the three ({@link replaceDeletedBuiltInStore}), and in a restore once
 * its settings are written; never between a restore's wipe and its rows, where
 * a new store would take the name the archive's own needs.
 *
 * Which store is which is the pointer in `instance_settings`, never the name:
 * a person may rename one ({@link builtInStoreName}).
 *
 * None of the three can be frozen (#1512): Quilltap keeps its own records in them,
 * and would lose what it could not write. `updateStore` refuses it, and an import
 * that brings one in frozen opens it. One that an older version switched off stays as
 * it is found, and a start says so; so does one that a backup has frozen, and the
 * restore's report says so ({@link restoredFrozenBuiltInStores}).
 *
 * Parent process only.
 *
 * @module mount-index/built-in-stores
 */

import { requireMainDb } from '@/lib/database/repositories/main-db';
import { requireMountIndexDb } from '@/lib/database/backends/sqlite/mount-index-guard';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { getErrorMessage } from '@/lib/error-utils';
import { setBuiltInStorePointer } from '@/lib/instance-settings';
import { readInstanceSettingTextSync } from '@/lib/instance-settings/raw-sync';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { isJobChild } from '@/lib/process/runtime';
import { publicErrorMessage } from '@/lib/public-error-text';
import { publishRealtime } from '@/lib/realtime/bus';
import { getRepositories } from '@/lib/repositories/factory';
import { createKeyedLock } from '@/lib/utils/keyed-lock';
import { storeIsFrozen } from './capabilities';
import { isStoreShut } from './file-op-error';
import { ensureFolderPath } from './folder-paths';
import { nextUniqueMountPointName } from './unique-mount-point-name';

const logger = createServiceLogger('MountIndex:BuiltInStores');

/** The stores, with the folders a new one is given: what the provisioning migrations made. */
export const BUILT_IN_STORES = [
  { pointer: 'generalMountPointId', name: 'Quilltap General', folders: ['Scenarios'] },
  {
    pointer: 'userUploadsMountPointId',
    name: 'Quilltap Uploads',
    folders: ['chat', 'images', 'shell', 'diagnostics', 'restored', 'uploads'],
  },
  { pointer: 'lanternBackgroundsMountPointId', name: 'Lantern Backgrounds', folders: ['generated', 'tool'] },
] as const;

type BuiltInStore = (typeof BUILT_IN_STORES)[number];

/**
 * What the store `id` is called when it is one of the three, whatever it is named
 * now; null for any other store.
 *
 * @throws when a pointer cannot be read: that is not "no built-in store"
 */
export function builtInStoreName(id: string): BuiltInStore['name'] | null {
  return BUILT_IN_STORES.find(({ pointer }) => readInstanceSettingTextSync(pointer) === id)?.name ?? null;
}

/** What is said of a built-in store that came frozen in an import. */
export const builtInOpenedWarning = (name: string): string =>
  `Document store "${name}" was frozen in the file. It is one of the stores that Quilltap keeps its own records in, and those cannot be frozen, so it was brought in unfrozen.`;

/** What is said of a built-in store that a restore gave back frozen. */
const builtInFrozenWarning = (name: string): string =>
  `Document store "${name}" was frozen when the backup was made, and it still is. It is one of the stores that Quilltap keeps its own records in, and it can save none there until you unfreeze it in the Scriptorium. After that it cannot be frozen again.`;

/**
 * After a restore has written its stores and its pointers: a sentence for the person
 * about each built-in store that it gave back frozen. A restore gives back what was
 * there (the owner, 2026-12-31), so such a store stays frozen, like one that is found
 * so at a start. `restored` are the ids of the stores the restore wrote. One that is
 * in a folder has its warning already: it is out of sight, and that one names the path.
 */
export async function restoredFrozenBuiltInStores(restored: ReadonlySet<string>): Promise<string[]> {
  const said: string[] = [];
  const { docMountPoints } = getRepositories();
  for (const { pointer, name } of BUILT_IN_STORES) {
    try {
      const id = readInstanceSettingTextSync(pointer);
      if (!id || !restored.has(id)) continue;
      const store = await withStrictRepositoryFailures(() => docMountPoints.findById(id));
      if (!store || !storeIsFrozen(store) || store.mountType !== 'database') continue;
      logger.warn('A restore gave a built-in store back frozen, as it was in the backup', { pointer, storeId: id });
      said.push(builtInFrozenWarning(store.name));
    } catch (error) {
      logger.warn('Could not read whether a restored built-in store is frozen', { pointer, error: getErrorMessage(error) });
      said.push(`${name} may be frozen: ${publicErrorMessage(error)} Look at it in the Scriptorium.`);
    }
  }
  return said;
}

export interface BuiltInStoreResult {
  pointer: BuiltInStore['pointer'];
  storeId: string;
  /** `kept`: the pointer named it. `adopted`: it was there without a pointer. `created`: it was not there. */
  how: 'kept' | 'adopted' | 'created';
}

/** One pass at a time: two at once would each find a store missing and make it. */
const builtInStoresLock = createKeyedLock('mount-index.built-in-stores');

/**
 * Make sure the three built-in stores exist and their pointers name them. A
 * store that is there is left as it is.
 *
 * A pointer or a store that cannot be read is never taken for a missing one:
 * nothing is made for it. Each store is seen to on its own, so one that fails
 * does not keep the others away.
 *
 * @throws when any of them could not be made sure of, naming each; when either
 *   database is not open; and in the job child
 */
export async function ensureBuiltInStores(): Promise<BuiltInStoreResult[]> {
  if (isJobChild()) throw new Error('The built-in stores are made by the parent process only');
  return builtInStoresLock('all', () => withStrictRepositoryFailures(ensureAll));
}

async function ensureAll(): Promise<BuiltInStoreResult[]> {
  // A pointer reads as absent while the main database is not open.
  requireMainDb('The built-in stores');
  requireMountIndexDb();

  const results: BuiltInStoreResult[] = [];
  const failures: string[] = [];
  for (const store of BUILT_IN_STORES) {
    try {
      results.push(await ensureOne(store));
    } catch (error) {
      logger.error('Could not make sure of a built-in store', { pointer: store.pointer, name: store.name, error: getErrorMessage(error) });
      failures.push(`${store.name} (${publicErrorMessage(error)})`);
    }
  }
  if (results.some((result) => result.how !== 'kept')) publishRealtime('mountPoints');
  if (failures.length > 0) throw new Error(`Some built-in stores are not there: ${failures.join('; ')}`);
  logger.debug('Checked the built-in stores', { stores: results });
  return results;
}

const FOUND_FROZEN = 'A built-in store is frozen, so Quilltap cannot save its own records in it. Unfreeze it in the Scriptorium; it cannot be frozen again.';

async function ensureOne({ pointer, name, folders }: BuiltInStore): Promise<BuiltInStoreResult> {
  const { docMountPoints } = getRepositories();

  const storedId = readInstanceSettingTextSync(pointer);
  const kept = storedId ? await docMountPoints.findById(storedId) : null;
  if (kept) {
    // An older version could switch it off. It is left as it is, and the log says what stops.
    if (storeIsFrozen(kept)) logger.warn(FOUND_FROZEN, { pointer, storeId: kept.id, name: kept.name });
    return { pointer, storeId: kept.id, how: 'kept' };
  }

  // A process that stopped between making the store and writing its pointer
  // left the store behind; so does a restore that could not write the pointer.
  const all = await docMountPoints.findAllOrThrow();
  const orphan = all.find((store) => store.name === name && store.mountType === 'database' && store.storeType === 'documents');
  const storeId = orphan?.id ?? (await createStoreNamed(nextUniqueMountPointName(new Set(all.map((store) => store.name)), name)));

  try {
    for (const folder of folders) await ensureFolderPath(storeId, folder);
  } catch (error) {
    // One that was here and is frozen is adopted as it is: the pointer is
    // not a write into it. The writers make the folder of a file as they go.
    if (!orphan || !isStoreShut(error)) throw error;
    logger.info('Adopted a built-in store that takes no write now; its missing folders were not made', { pointer, storeId });
    if (storeIsFrozen(orphan)) logger.warn(FOUND_FROZEN, { pointer, storeId, name: orphan.name });
  }
  // Last, so that a pointer never names a store that is half made.
  await setBuiltInStorePointer(pointer, storeId);

  const how = orphan ? 'adopted' : 'created';
  logger.info('Put a built-in store back', { pointer, name, storeId, how, formerId: storedId });
  return { pointer, storeId, how };
}

async function createStoreNamed(name: string): Promise<string> {
  const store = await getRepositories().docMountPoints.create({
    name,
    basePath: '',
    mountType: 'database',
    storeType: 'documents',
    includePatterns: [],
    excludePatterns: ['.git', 'node_modules', '.obsidian', '.trash'],
    enabled: true,
    lastScannedAt: null,
    scanStatus: 'idle',
    lastScanError: null,
    conversionStatus: 'idle',
    conversionError: null,
    fileCount: 0,
    chunkCount: 0,
    totalSizeBytes: 0,
  });
  return store.id;
}

/**
 * {@link ensureBuiltInStores} for a wipe or a restore, whose own work is done
 * whatever happens here: null when the stores are there, else one sentence for
 * the person. The next start tries again.
 */
export async function ensureBuiltInStoresOrWarning(): Promise<string | null> {
  try {
    await ensureBuiltInStores();
    return null;
  } catch (error) {
    logger.warn('The built-in stores could not be put back; the next start tries again', { error: getErrorMessage(error) });
    return `Quilltap's built-in document stores could not all be made. It tries again at the next start. ${publicErrorMessage(error)}`;
  }
}

/**
 * After a person has deleted the store `deletedId`: when it was a built-in one,
 * put it back, empty, at once. Until then what is saved for it would be
 * refused. Null when it was no built-in store or is back, else one sentence for
 * the person.
 */
export async function replaceDeletedBuiltInStore(deletedId: string): Promise<string | null> {
  let wasBuiltIn: boolean;
  try {
    wasBuiltIn = builtInStoreName(deletedId) !== null;
  } catch (error) {
    // It may have been one: the pass below keeps what is there, or says what failed.
    logger.warn('Could not read whether a deleted store was a built-in one', { deletedId, error: getErrorMessage(error) });
    wasBuiltIn = true;
  }
  logger.debug('A store was deleted', { deletedId, wasBuiltIn });
  return wasBuiltIn ? ensureBuiltInStoresOrWarning() : null;
}
