/**
 * Request schemas for the routes the item factories build (`../families/`):
 * the Wardrobe, the Inventory, Disguises and the Atlas at every tier, an
 * item's images, an owner's linked stores and one scenario file.
 *
 * `itemImagesContainerQuerySchema`, `itemImagesGenerateBodySchema`,
 * `itemImageLinkIdBodySchema` and `linkMountPointSchema` are the objects the
 * factories parse with. The `…Query` objects describe what a factory reads one
 * parameter at a time; it does not parse with them.
 * Data layer: imports only `zod`.
 */
import { z } from 'zod';
import { linkIdField, refusedFileIdField } from '@/lib/schemas/stored-file-fields';

const optionalString = () => z.string().optional();

// ---------------------------------------------------------------------------
// Item images (`lib/mount-index/item-images-route.ts`)
// ---------------------------------------------------------------------------

export const ItemImagesScopeSchema = z.enum(['character', 'project', 'group', 'general']);

/** `?scope=&id=`: the container the item lives in; `id` is required for all but general. */
export const itemImagesContainerQuerySchema = z
  .object({ scope: ItemImagesScopeSchema, id: z.string().min(1).optional() })
  .refine((q) => q.scope === 'general' || !!q.id, { message: 'id is required for this scope' });

export const itemImagesGenerateBodySchema = z.object({ imageProfileId: z.string().min(1).nullable().optional() });

/**
 * One of an item's pictures, by its link id (`link-image`, `set-current`,
 * `delete-image`); `fileId` is refused (refactor 4.17 Phase 5).
 */
export const itemImageLinkIdBodySchema = z.object({ linkId: linkIdField(), ...refusedFileIdField });

// ---------------------------------------------------------------------------
// Owner mount links (`lib/mount-index/owner-mount-links-routes.ts`)
// ---------------------------------------------------------------------------

export const linkMountPointSchema = z.object({
  mountPointId: z.string().min(1, 'Mount point ID is required'),
});

/** Describes what an owner's mount-link `DELETE` reads; the route parses the value with `linkMountPointSchema`. */
export const unlinkMountPointQuery = z.object({ mountPointId: optionalString() });

// ---------------------------------------------------------------------------
// Tiered item collections and items (descriptive)
// ---------------------------------------------------------------------------

/** Describes what a tier's list reads: `?includeArchived=true` (or bare) shows archived items. */
export const includeArchivedQuery = z.object({ includeArchived: optionalString() });

/**
 * Describes what a character's Wardrobe or Inventory list reads: `?shared=true`
 * lists the whole pool the character reaches, its project tier named by
 * `?projectId=`, else `?chatId=`'s project.
 */
export const characterPoolListQuery = z.object({
  includeArchived: optionalString(),
  shared: optionalString(),
  projectId: optionalString(),
  chatId: optionalString(),
});

/** Describes the project context the Inventory reads for a pool: `?projectId=`, else `?chatId=`'s project. */
export const projectContextQuery = z.object({ projectId: optionalString(), chatId: optionalString() });

/** Describes what an Inventory item's `DELETE` reads: `?force=true` bakes an archetype's instances first. */
export const inventoryDeleteQuery = z.object({ force: optionalString() });

/**
 * `POST …/atlas?action=import-lorebook`: a SillyTavern World Info file, a
 * character book or a whole card, as parsed JSON (`lib/sillytavern/lorebook.ts`
 * reads it); `name` is the book's name (a World Info file's is its file
 * name); `folder` files the entries (absent: a folder named after the book;
 * `''`: the top level).
 */
export const importAtlasLorebookSchema = z.object({
  lorebook: z.unknown().refine((value) => value !== undefined && value !== null, { message: 'A lorebook is required' }),
  name: z.string().max(300).nullish(),
  folder: z.string().max(900).nullish(),
});

/** `POST /api/v1/characters/[id]/atlas?action=import-card-lorebook`: where to file the card's book (as above). */
export const importCardLorebookSchema = z.object({
  folder: z.string().max(900).nullish(),
});

/** Describes what `?action=export-lorebook` reads: `?folder=` exports only that folder and those under it; `?includeArchived=true` keeps archived entries (as disabled). */
export const atlasLorebookExportQuery = z.object({ folder: optionalString(), includeArchived: optionalString() });

/** Describes what the Atlas's `?action=lore-defaults` reads: the tier a draft would be filed in. */
export const atlasLoreDefaultsQuery = z.object({ scope: optionalString(), id: optionalString() });

// ---------------------------------------------------------------------------
// Disguises (`lib/disguises/routes/disguise-route-factory.ts`)
// ---------------------------------------------------------------------------

/** `POST …/disguises/[disguiseId]?action=discard-held-mail`: the letters to discard, or `'all'`. */
export const discardHeldMailSchema = z.object({ ids: z.union([z.literal('all'), z.array(z.string().min(1)).max(500)]) }).strict();
