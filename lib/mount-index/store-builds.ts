/**
 * The stores an import builds beside the ones it overwrites.
 *
 * The new contents of a document store are written into a store of their own,
 * and take the place of the old ones at the end, in one transaction
 * (`swap-store.ts`). Until then that store is a half-made thing that nobody may
 * use: it is switched off and marked as being converted, which together keep it
 * from every reader (`storeOutOfSight`, `capabilities.ts`; switched off alone it
 * would be a frozen store, which is read). Every guarded writer, a scan, a
 * conversion and a delete refuse it. The import writes beneath those doors.
 *
 * A server that stops while one is built leaves it behind. So its id is on a
 * list, `store_builds_v1` in `instance_settings`, from before it is made until it
 * is gone, and every start removes what is on the list
 * ({@link removeLeftStoreBuilds}). The list holds only ids that were minted here,
 * and a store that somebody has come to use since is taken off it and kept.
 *
 * Parent process only, like the import.
 *
 * @module mount-index/store-builds
 */

import { randomUUID } from 'crypto';

import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { DatabaseUnavailableError } from '@/lib/database/repository-errors';
import { getErrorMessage } from '@/lib/error-utils';
import { INSTANCE_SETTING_KEYS } from '@/lib/instance-settings/keys';
import { readInstanceSettingTextSync, writeInstanceSettingTextSync } from '@/lib/instance-settings/raw-sync';
import { logger } from '@/lib/logger';
import { deleteStoreCascade } from '@/lib/mount-index/delete-store-cascade';
import { getRepositories } from '@/lib/repositories/factory';

const log = logger.child({ module: 'mount-index:store-builds' });

const LIST = 'store_builds_v1';

/** What the name of a store being built ends in. No other store has it. */
const nameEnding = (id: string): string => `(being imported, ${id})`;

function readList(): string[] {
  const text = readInstanceSettingTextSync(LIST);
  if (text === null) return [];
  try {
    return INSTANCE_SETTING_KEYS[LIST].schema.parse(JSON.parse(text)) as string[];
  } catch {
    log.warn('The list of document stores being built is not a list; it is started again');
    return [];
  }
}

function writeList(ids: string[]): void {
  if (!writeInstanceSettingTextSync(LIST, JSON.stringify(ids))) {
    throw new Error('the database is not open');
  }
}

/** Whether a store is on the list: an import is building it, or was when the server stopped. */
export const isStoreBeingBuilt = (id: string): boolean => readList().includes(id);

/** Take a store off the list, once it is gone: swapped in, or removed. */
export function forgetStoreBuild(id: string): void {
  const list = readList();
  if (list.includes(id)) writeList(list.filter((other) => other !== id));
}

/**
 * Make an empty store in the database, to be filled and then swapped into the
 * store named `forName`.
 *
 * @throws when it cannot be recorded or made
 */
export async function beginStoreBuild(forName: string): Promise<string> {
  const id = randomUUID();
  writeList([...readList(), id]);
  const making = getRepositories().docMountPoints.create(
    {
      name: `${forName} ${nameEnding(id)}`,
      basePath: '',
      mountType: 'database',
      storeType: 'documents',
      includePatterns: [],
      excludePatterns: [],
      enabled: false,
      lastScannedAt: null,
      scanStatus: 'idle',
      lastScanError: null,
      conversionStatus: 'converting',
      conversionError: null,
      fileCount: 0,
      chunkCount: 0,
      totalSizeBytes: 0,
    },
    { id },
  );
  try {
    await making;
  } catch (error) {
    dropStoreBuild(id);
    throw error;
  }
  log.debug('A document store is being built', { builtId: id });
  return id;
}

/** Remove a store that will not be swapped in. One that cannot be removed now stays on the list for the next start. */
export function dropStoreBuild(id: string): void {
  try {
    const removed = deleteStoreCascade(id);
    forgetStoreBuild(id);
    log.debug('A document store that was being built was removed', { builtId: id, links: removed.links, folders: removed.folders });
  } catch (error) {
    log.error('A half-built document store could not be removed; the next start tries again', { builtId: id, error: getErrorMessage(error) });
  }
}

/** What is there of a listed store: nothing, the build as it was left, or one that somebody has renamed or switched on. */
function stateOf(id: string): 'gone' | 'build' | 'in use' {
  const db = getRawMountIndexDatabase();
  if (!db) throw new DatabaseUnavailableError('Mount index database not initialized');
  // Read plainly: a row that cannot be used is not one that is gone.
  const row = db.prepare('SELECT name, enabled FROM doc_mount_points WHERE id = ?').get(id) as { name: string; enabled: number } | undefined;
  if (!row) return 'gone';
  return row.enabled === 0 && row.name.endsWith(nameEnding(id)) ? 'build' : 'in use';
}

/**
 * At start-up, before anything reads the stores: remove the ones that an import
 * was building when the server stopped. The stores they were for were not
 * touched. Never while an import can run.
 *
 * @returns how many were there to remove
 * @throws when the list or a store on it cannot be read
 */
export function removeLeftStoreBuilds(): number {
  const ids = readList();
  let removed = 0;
  for (const id of ids) {
    const state = stateOf(id);
    if (state === 'build') {
      dropStoreBuild(id);
      removed += 1;
      continue;
    }
    if (state === 'in use') log.warn('A document store that an import had begun is in use now, and is kept', { builtId: id });
    forgetStoreBuild(id);
  }
  if (removed > 0) log.info('Removed document stores that an import had not finished building', { removed });
  else log.debug('No half-built document store was left behind', { listed: ids.length });
  return removed;
}
