/**
 * The id of an item that a chat can name: a garment in the outfit it keeps, an object
 * in the list of what a character carries.
 *
 * Each family has its own rule for the id of a file, and this asks that rule. An
 * object has the id its file says, which has to be a UUID; without one it is no object.
 * A garment whose file says none, or one that is no UUID, has an id made from where the
 * file is (`wardrobeItemIdForDocument`), so its own text does not hold it. And a
 * wardrobe may still be one `wardrobe.json`. So the garments of a store are what the
 * wardrobe's own reader lists, and nothing here says again what that reader reads.
 *
 * @module mount-index/item-ids
 */

import { parseFrontmatter } from '@/lib/doc-edit/markdown-parser';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { getErrorMessage } from '@/lib/error-utils';
import { isInventoryItemDocumentPath } from '@/lib/inventory/folders';
import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { parseJsonOr } from '@/lib/utils/safe-json';
import { isUuidShaped } from '@/lib/utils/stable-uuid';
import { isWardrobeItemDocumentPath, wardrobeItemIdForDocument } from '@/lib/wardrobe/vault-parsers';
import { readCharacterVaultWardrobe } from '@/lib/wardrobe/vault-readers';

const log = logger.child({ module: 'mount-index:item-ids' });

interface ItemFile { mountPointId: string; relativePath: string; content: string }
type Fields = Record<string, unknown> | null;

/** The two families whose items a chat names: which files are theirs, and the id of each. */
const FAMILIES = {
  garment: {
    folder: 'Wardrobe', ext: '.md', isItemPath: isWardrobeItemDocumentPath,
    fieldsOf: (text: string): Fields => parseFrontmatter(text).data,
    idOf: (file: ItemFile): string | null => wardrobeItemIdForDocument(file),
    idsIn: async (store: string): Promise<string[]> => (await readCharacterVaultWardrobe(store))?.items.map(({ id }) => id) ?? [],
  },
  object: {
    folder: 'Inventory', ext: '.json', isItemPath: isInventoryItemDocumentPath,
    fieldsOf: (text: string): Fields => parseJsonOr<Fields>(text, null),
    idOf: (_file: ItemFile, fields: Fields): string | null => (isUuidShaped(fields?.id) ? fields!.id as string : null),
    idsIn: async (store: string): Promise<string[]> =>
      idsOf(await getRepositories().docMountDocuments.findManyByMountPointsInFolder([store], 'Inventory', '.json', { recursive: true })),
  },
} as const;

export type NamedItemFamily = keyof typeof FAMILIES;

export interface NamedItem {
  family: NamedItemFamily;
  id: string;
  /** What to call it: its title or name, or that of its file. */
  title: string;
}

/** The item that a file is of; null for any other file. */
export function namedItemOf(file: ItemFile): NamedItem | null {
  const { relativePath, content } = file;
  for (const family of Object.keys(FAMILIES) as NamedItemFamily[]) {
    const { ext, isItemPath, fieldsOf, idOf } = FAMILIES[family];
    if (!isItemPath(relativePath)) continue;
    const fields = fieldsOf(content);
    const id = idOf(file, fields);
    if (id === null) return null;
    const called = [fields?.title, fields?.name].find((name): name is string => typeof name === 'string' && name.trim() !== '');
    return { family, id, title: called?.trim() ?? relativePath.slice(relativePath.lastIndexOf('/') + 1, -ext.length) };
  }
  return null;
}

const idsOf = (files: readonly ItemFile[]): string[] => files.flatMap((file) => namedItemOf(file)?.id ?? []);

/** What became of the question which items have a file. */
export interface ItemsLookedFor {
  there: Set<string>;
  /** Those that were not found where a read failed: nobody may say that they are not there. */
  unknown: Set<string>;
}

/**
 * Which of these items have a file, in whatever store. First by a list of what is in the
 * stores that their left-out writes were for. One save writes a whole folder again, so
 * nearly all are found there, whatever their number. Then the few that are left by one
 * search of every store for a file that says their id. An id that no file says is made
 * from the store too, so only the first step can find it, and only there.
 *
 * Never throws for a failed read: what it leaves open is `unknown`.
 *
 * @param madeFor each item's id, with the stores that the left-out writes of it were for
 */
export async function itemsThatExist(family: NamedItemFamily, madeFor: ReadonlyMap<string, ReadonlySet<string>>): Promise<ItemsLookedFor> {
  const { folder, ext, idsIn } = FAMILIES[family];
  const there = new Set<string>();
  const look = (ids: readonly string[]): void => {
    for (const id of ids) if (madeFor.has(id)) there.add(id);
  };
  const unread = new Set<string>();
  const stores = new Set([...madeFor.values()].flatMap((ofOne) => [...ofOne]));
  return withStrictRepositoryFailures(async () => {
    for (const store of stores) {
      try {
        look(await idsIn(store));
      } catch (error) {
        unread.add(store);
        log.warn('Could not read which items a store has; none of them is taken for missing', { family, mountPointId: store, error: getErrorMessage(error) });
      }
    }
    const left = [...madeFor.keys()].filter((id) => !there.has(id));
    let searched = true;
    try {
      look(idsOf(await getRepositories().docMountDocuments.findManyInFolderContaining(folder, ext, left)));
    } catch (error) {
      searched = false;
      log.warn('Could not search the stores for items; none of them is taken for missing', { family, items: left.length, error: getErrorMessage(error) });
    }
    const unknown = new Set(left.filter((id) => !there.has(id) && (!searched || [...madeFor.get(id)!].some((store) => unread.has(store)))));
    log.debug('Looked for the files of items', { family, items: madeFor.size, stores: stores.size, there: there.size, unknown: unknown.size });
    return { there, unknown };
  });
}
