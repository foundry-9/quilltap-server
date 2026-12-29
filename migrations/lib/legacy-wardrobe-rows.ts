/**
 * Read the rows of the retired `wardrobe_items` table.
 *
 * Kept for the two paths that project a character's rows into a vault before
 * `drop-wardrobe-items-table-v1` removes the table, the one-time startup
 * refresh (`lib/startup/refresh-vault-wardrobe.ts`) and the
 * `cutover-characters-to-vault` migration, and for the backup, which must not
 * be silent about rows that are in no vault yet. Once the table is gone this reads
 * nothing. The wardrobe repository no longer knows the table exists.
 *
 * @module migrations/lib/legacy-wardrobe-rows
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import { getRawDatabase } from '../../lib/database/backends/sqlite/client';
import { DatabaseUnavailableError } from '../../lib/database/repository-errors';
import { WardrobeItemSchema, type WardrobeItem, type WardrobeItemType } from '../../lib/schemas/wardrobe.types';
import { tableExists } from './database-utils';
import { groupRowIdsByCharacter, wardrobeOwnersUnproven } from './wardrobe-projection-evidence';

/** "true" once the shared rows (no character) are in Quilltap General. */
const SHARED_MOVED_FLAG = 'shared_wardrobe_moved_to_general_v1';

interface LegacyWardrobeRow {
  id: string;
  characterId: string | null;
  title: string;
  description: string | null;
  types: string | null;
  componentItemIds?: string | null;
  appropriateness: string | null;
  isDefault: number | null;
  migratedFromClothingRecordId: string | null;
  archivedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

function parseIdList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Whether the retired table holds any row at all (false once it is gone). A
 * database born after the vault cutover has the table but never a row in it.
 */
export function hasAnyLegacyWardrobeRows(): boolean {
  const db = getRawDatabase();
  if (!db) return false;
  const table = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'wardrobe_items'`)
    .get();
  if (!table) return false;
  return Boolean(db.prepare(`SELECT 1 FROM "wardrobe_items" LIMIT 1`).get());
}

/** Every legacy row for the character (archived included), or `[]` once the table is gone. */
export function readLegacyWardrobeRows(characterId: string): WardrobeItem[] {
  const db = getRawDatabase();
  if (!db) return [];
  const table = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'wardrobe_items'`)
    .get();
  if (!table) return [];
  const rows = db
    .prepare(`SELECT * FROM "wardrobe_items" WHERE "characterId" = ?`)
    .all(characterId) as LegacyWardrobeRow[];
  return rows.map(itemOfRow);
}

export interface UnprovenLegacyWardrobe {
  /** Items a restore can write into a vault or into Quilltap General. */
  restorable: WardrobeItem[];
  /** The titles of the others, whose table is their only home. */
  homeless: string[];
}

/**
 * The rows that are not proven to be in any vault: those of a character
 * {@link wardrobeOwnersUnproven} names, and the shared ones while the startup
 * task that moves them has not finished. A row of a character that no longer
 * exists is nobody's and is left out. Throws when it cannot tell.
 *
 * @param mountDb the mount index, or null when it is not open: then no store
 *   can be checked, and nothing is restorable
 */
export function readUnprovenLegacyWardrobe(mountDb: DatabaseType | null): UnprovenLegacyWardrobe {
  const result: UnprovenLegacyWardrobe = { restorable: [], homeless: [] };
  const db = getRawDatabase();
  if (!db) throw new DatabaseUnavailableError('Main database not initialized');
  if (!tableExists(db, 'wardrobe_items')) return result;
  const rows = db.prepare(`SELECT * FROM "wardrobe_items" ORDER BY "title"`).all() as LegacyWardrobeRow[];
  if (rows.length === 0) return result;

  const { vaultless, unprojected } = wardrobeOwnersUnproven(db, mountDb, groupRowIdsByCharacter(rows));
  const unproven = new Set([...vaultless, ...unprojected]);
  const sharedMoved = tableExists(db, 'instance_settings')
    && (db.prepare(`SELECT "value" AS value FROM "instance_settings" WHERE "key" = ?`).get(SHARED_MOVED_FLAG) as { value: string } | undefined)?.value === 'true';

  // A restore writes an item only into a vault that is there, and never into an archived character's.
  const owner = db.prepare(`SELECT "characterDocumentMountPointId" AS vaultId, "archivedAt" FROM "characters" WHERE "id" = ?`);
  const store = mountDb && tableExists(mountDb, 'doc_mount_points') && mountDb.prepare(`SELECT 1 FROM "doc_mount_points" WHERE "id" = ?`);
  const writable = new Set(unprojected.filter((id) => {
    const { vaultId, archivedAt } = owner.get(id) as { vaultId: string | null; archivedAt: string | null };
    return !archivedAt && Boolean(vaultId && store && store.get(vaultId));
  }));

  for (const row of rows) {
    if (row.characterId === null ? sharedMoved : !unproven.has(row.characterId)) continue;
    const item = WardrobeItemSchema.safeParse(itemOfRow(row));
    if (item.success && mountDb && (row.characterId === null || writable.has(row.characterId))) result.restorable.push(item.data);
    else result.homeless.push(row.title);
  }
  return result;
}

function itemOfRow(row: LegacyWardrobeRow): WardrobeItem {
  return {
    id: row.id,
    characterId: row.characterId,
    title: row.title,
    description: row.description ?? null,
    types: parseIdList(row.types) as WardrobeItemType[],
    componentItemIds: parseIdList(row.componentItemIds),
    appropriateness: row.appropriateness ?? null,
    isDefault: row.isDefault === 1,
    replace: false,
    migratedFromClothingRecordId: row.migratedFromClothingRecordId ?? null,
    archivedAt: row.archivedAt ?? null,
    folder: '',
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
