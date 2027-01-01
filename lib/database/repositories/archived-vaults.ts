/**
 * Which stores are vaults of archived characters, for the inside of a write to the
 * mount index, where nothing can be waited for. `archivedOwnerOf` asks the same of one
 * store before a write (`lib/mount-index/archived-owner.ts`).
 *
 * @module lib/database/repositories/archived-vaults
 */

import { logger } from '@/lib/logger';
import { sqlInList } from '../backends/sqlite/in-list';
import { requireMainDb } from './main-db';

/** A store as its row has it; only one of type `character` is anybody's vault. */
interface StoreRow {
  id: string;
  storeType: string;
}

/**
 * The ids, of these stores, whose character is archived. The characters are in the
 * main database: a read of them that fails throws, which rolls the write back.
 */
export function archivedVaultsAmong(stores: readonly StoreRow[]): Set<string> {
  const vaults = stores.filter(({ storeType }) => storeType === 'character').map(({ id }) => id);
  if (vaults.length === 0) return new Set();
  const list = sqlInList(vaults);
  const rows = requireMainDb('Archived character vaults').prepare(
    `SELECT characterDocumentMountPointId AS id FROM characters
      WHERE archivedAt IS NOT NULL AND archivedAt <> '' AND characterDocumentMountPointId IN ${list.sql}`
  ).all(...list.params) as { id: string }[];
  logger.debug('Asked which vaults are of archived characters', { vaults: vaults.length, archived: rows.length });
  return new Set(rows.map(({ id }) => id));
}
