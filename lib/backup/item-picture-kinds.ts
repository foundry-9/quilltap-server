/**
 * The item families whose files name a picture, in one table (refactor 5.1,
 * S14.P11). An item's current picture is a stored-file id inside the item's own
 * file (`imageFileId`), which a restore that gives every link a new id does not
 * rewrite by itself: it plans the changes from this table, family by family
 * (`planItemImagePointerFixes`), and writes them at step 22f-ter
 * (`restore/repoint-item-pictures.ts`).
 *
 * A family that is not here keeps the old id and loses its pictures. The type
 * asks for every {@link ItemFamilyKind}, and `item-picture-kinds.test.ts` holds
 * the table equal to `itemFamilies()` (`lib/startup/settle-legacy-file-references.ts`),
 * which writes the pictures of every family: here, for the import, for the wake
 * of an archived character and for a backup's older file ids.
 *
 * Not `ITEM_PICTURE_KINDS` of `lib/folder-browser/item-picture.ts`, which is how
 * the app shows an item's pictures.
 *
 * @module backup/item-picture-kinds
 */

import { isAtlasEntryDocumentPath } from '@/lib/atlas/folders';
import { isDisguiseDocumentPath } from '@/lib/disguises/folders';
import { parseFrontmatter } from '@/lib/doc-edit/markdown-parser';
import { isInventoryItemDocumentPath } from '@/lib/inventory/folders';
import type { ItemFamilyKind } from '@/lib/mount-index/item-tiers';
import { isWardrobeItemDocumentPath, wardrobeItemIdForDocument } from '@/lib/wardrobe/vault-parsers';

/** An item's file, and the store it is in. */
export interface ItemPictureDocument {
  mountPointId: string;
  relativePath: string;
  content: string;
}

export interface RestoredItemPictureKind {
  family: ItemFamilyKind;
  /** For log lines and warnings. */
  noun: string;
  /**
   * True when an item's id is always the one in its file, so it is the same
   * after a restore. A wardrobe file without an id has one made from its store
   * and path, which follows the store's new id.
   */
  idIsInFile: boolean;
  isDocumentPath(relativePath: string): boolean;
  /** The file's id and current picture, or null when it is not an item. */
  read(doc: ItemPictureDocument): { id: string; imageFileId: unknown } | null;
}

/** The id and picture an item file's frontmatter carries. */
function readFrontmatterItem({ content }: ItemPictureDocument): { id: string; imageFileId: unknown } | null {
  const data = parseFrontmatter(content.replace(/\r\n/g, '\n')).data;
  const id = data?.id;
  return typeof id === 'string' && id.length > 0 ? { id, imageFileId: data?.imageFileId } : null;
}

const KINDS: Record<ItemFamilyKind, Omit<RestoredItemPictureKind, 'family'>> = {
  wardrobe: {
    noun: 'Wardrobe',
    idIsInFile: false,
    isDocumentPath: isWardrobeItemDocumentPath,
    read: (doc) => ({
      id: wardrobeItemIdForDocument(doc),
      imageFileId: parseFrontmatter(doc.content).data?.imageFileId,
    }),
  },
  inventory: {
    noun: 'Inventory',
    idIsInFile: true,
    isDocumentPath: isInventoryItemDocumentPath,
    read({ content }) {
      try {
        const json: unknown = JSON.parse(content);
        if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
        const { id, imageFileId } = json as Record<string, unknown>;
        return typeof id === 'string' && id.length > 0 ? { id, imageFileId } : null;
      } catch {
        return null;
      }
    },
  },
  atlas: {
    noun: 'Atlas',
    idIsInFile: true,
    isDocumentPath: isAtlasEntryDocumentPath,
    read: readFrontmatterItem,
  },
  disguises: {
    noun: 'Disguises',
    idIsInFile: true,
    isDocumentPath: isDisguiseDocumentPath,
    read: readFrontmatterItem,
  },
};

/** Every item family, in the order a restore repoints them. */
export const RESTORED_ITEM_PICTURES: readonly RestoredItemPictureKind[] =
  (Object.keys(KINDS) as ItemFamilyKind[]).map((family) => ({ family, ...KINDS[family] }));
