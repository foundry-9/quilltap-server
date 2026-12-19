/**
 * Whether a character's legacy `wardrobe_items` rows are in its vault.
 *
 * The one-time projection (`lib/startup/refresh-vault-wardrobe.ts`) skips a
 * character that has no vault and sets its flag anyway. A character that gets
 * its vault afterwards therefore has a vault and unprojected rows, and "has a
 * vault" alone proves nothing (#761). Three callers need the real answer: the
 * projection's catch-up pass, `drop-wardrobe-items-table-v1` before it drops
 * the rows, and `remove-wardrobe-items-snapshot-v1` before it deletes the
 * last copy of them.
 *
 * A character's rows are proven to be in its vault when either
 *   - the projection recorded the character in
 *     `instance_settings['wardrobe_folder_projected_characters_v1']`, or
 *   - a garment file under the vault's `Wardrobe/` folder carries the id of
 *     one of those rows. The projection writes all of a character's rows at
 *     once, so one id is proof for all; the ones that are missing were
 *     deleted since.
 *
 * The second test also covers every database projected before the record
 * existed. Its one wrong answer is on the safe side: a character whose
 * owner has since deleted every projected garment reads as unproven.
 *
 * @module migrations/lib/wardrobe-projection-evidence
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import { columnExists, tableExists } from './database-utils';

/** JSON array of character ids whose legacy rows the projection put in their vault. */
export const PROJECTED_CHARACTERS_KEY = 'wardrobe_folder_projected_characters_v1';

const WARDROBE_FOLDER_PREFIX = 'Wardrobe/';

/** The recorded character ids; empty when there is no record or it does not parse. */
export function readProjectedCharacterIds(mainDb: DatabaseType): Set<string> {
  if (!tableExists(mainDb, 'instance_settings')) return new Set();
  const row = mainDb
    .prepare(`SELECT "value" AS value FROM "instance_settings" WHERE "key" = ?`)
    .get(PROJECTED_CHARACTERS_KEY) as { value: string | null } | undefined;
  if (!row?.value) return new Set();
  try {
    const parsed = JSON.parse(row.value);
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

/** The `id:` a garment file's frontmatter carries, or null. */
function frontmatterId(content: string): string | null {
  if (!content.startsWith('---')) return null;
  const end = content.indexOf('\n---', 3);
  const block = end === -1 ? content : content.slice(0, end);
  const match = block.match(/^id:\s*["']?([^"'\s]+)["']?\s*$/m);
  return match ? match[1] : null;
}

/** The item ids of every garment file under the vault's `Wardrobe/` folder. */
export function vaultWardrobeItemIds(mountDb: DatabaseType, vaultId: string): Set<string> {
  const ids = new Set<string>();
  if (
    !tableExists(mountDb, 'doc_mount_file_links') ||
    !tableExists(mountDb, 'doc_mount_documents') ||
    !columnExists(mountDb, 'doc_mount_file_links', 'relativePath')
  ) {
    return ids;
  }
  const rows = mountDb
    .prepare(
      `SELECT d."content" AS content
         FROM "doc_mount_file_links" l
         JOIN "doc_mount_documents" d ON d."fileId" = l."fileId"
        WHERE l."mountPointId" = ?
          AND substr(l."relativePath", 1, ${WARDROBE_FOLDER_PREFIX.length}) = ?`,
    )
    .all(vaultId, WARDROBE_FOLDER_PREFIX) as Array<{ content: unknown }>;
  for (const row of rows) {
    const id = typeof row.content === 'string' ? frontmatterId(row.content) : null;
    if (id) ids.add(id);
  }
  return ids;
}

export interface WardrobeOwnersUnproven {
  /** Characters that own rows and have no vault: the rows are nowhere else. */
  vaultless: string[];
  /** Characters that own rows and have a vault that holds none of them. */
  unprojected: string[];
}

/**
 * Of the characters that own the given rows, the ones whose rows are not
 * proven to be in a vault. A character that no longer exists owns nothing.
 * The caller has checked that `characters.characterDocumentMountPointId`
 * exists.
 *
 * @param rowIdsByCharacter each owning character's row ids
 * @param mountDb the mount index, or null when it is not there (every
 *   unrecorded character with a vault is then unproven)
 */
export function wardrobeOwnersUnproven(
  mainDb: DatabaseType,
  mountDb: DatabaseType | null,
  rowIdsByCharacter: ReadonlyMap<string, ReadonlySet<string>>,
): WardrobeOwnersUnproven {
  const result: WardrobeOwnersUnproven = { vaultless: [], unprojected: [] };
  if (rowIdsByCharacter.size === 0) return result;

  const recorded = readProjectedCharacterIds(mainDb);
  const findCharacter = mainDb.prepare(
    `SELECT "characterDocumentMountPointId" AS vaultId FROM "characters" WHERE "id" = ?`,
  );
  for (const [characterId, rowIds] of rowIdsByCharacter) {
    const character = findCharacter.get(characterId) as { vaultId: string | null } | undefined;
    if (!character) continue;
    if (!character.vaultId) {
      result.vaultless.push(characterId);
      continue;
    }
    if (recorded.has(characterId)) continue;
    const inVault = mountDb ? vaultWardrobeItemIds(mountDb, character.vaultId) : new Set<string>();
    let held = false;
    for (const id of rowIds) {
      if (inVault.has(id)) {
        held = true;
        break;
      }
    }
    if (!held) result.unprojected.push(characterId);
  }
  return result;
}

/** Group `{ id, characterId }` rows by owning character; ownerless rows are left out. */
export function groupRowIdsByCharacter(
  rows: ReadonlyArray<{ id?: unknown; characterId?: unknown }>,
): Map<string, Set<string>> {
  const byCharacter = new Map<string, Set<string>>();
  for (const row of rows) {
    if (typeof row?.characterId !== 'string' || !row.characterId) continue;
    const ids = byCharacter.get(row.characterId) ?? new Set<string>();
    if (typeof row.id === 'string' && row.id) ids.add(row.id);
    byCharacter.set(row.characterId, ids);
  }
  return byCharacter;
}
