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
 * a person may rename one.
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

async function ensureOne({ pointer, name, folders }: BuiltInStore): Promise<BuiltInStoreResult> {
  const { docMountPoints } = getRepositories();

  const storedId = readInstanceSettingTextSync(pointer);
  if (storedId && (await docMountPoints.findById(storedId))) return { pointer, storeId: storedId, how: 'kept' };

  // A process that stopped between making the store and writing its pointer
  // left the store behind; so does a restore that could not write the pointer.
  const all = await docMountPoints.findAllOrThrow();
  const orphan = all.find((store) => store.name === name && store.mountType === 'database' && store.storeType === 'documents');
  const storeId = orphan?.id ?? (await createStoreNamed(nextUniqueMountPointName(new Set(all.map((store) => store.name)), name)));

  try {
    for (const folder of folders) await ensureFolderPath(storeId, folder);
  } catch (error) {
    // One that was here and is switched off is adopted as it is: the pointer is
    // not a write into it. The writers make the folder of a file as they go.
    if (!orphan || !isStoreShut(error)) throw error;
    logger.info('Adopted a built-in store that takes no write now; its missing folders were not made', { pointer, storeId });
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
    wasBuiltIn = BUILT_IN_STORES.some(({ pointer }) => readInstanceSettingTextSync(pointer) === deletedId);
  } catch (error) {
    // It may have been one: the pass below keeps what is there, or says what failed.
    logger.warn('Could not read whether a deleted store was a built-in one', { deletedId, error: getErrorMessage(error) });
    wasBuiltIn = true;
  }
  logger.debug('A store was deleted', { deletedId, wasBuiltIn });
  return wasBuiltIn ? ensureBuiltInStoresOrWarning() : null;
}
