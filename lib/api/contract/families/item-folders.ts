/**
 * The folder actions every tiered item collection answers (Wardrobe, the
 * Inventory, the Atlas, Disguises): `itemFolderActionHandlers` in
 * `lib/mount-index/item-folder-routes.ts` builds their handlers, and each
 * collection family below declares them through this table. The filing and
 * transfer actions the collections share are here too, so each is described
 * once.
 */
import { read, write, type ActionSet, type OperationSpec } from '../define';

export const ITEM_FOLDER_ACTIONS = ['create-folder', 'rename-folder', 'delete-folder'] as const;

export type ItemFolderAction = (typeof ITEM_FOLDER_ACTIONS)[number];

/** `GET ?action=folders` on every collection. */
export const FOLDERS_OP: OperationSpec = read('List the folders of the tier\'s store for this kind of item');

/** The folder write actions, in `ITEM_FOLDER_ACTIONS` order. */
export const ITEM_FOLDER_OPS: ActionSet<ItemFolderAction> = {
  'create-folder': write('Create a folder for this kind of item, provisioning the tier\'s store if it has none'),
  'rename-folder': write('Rename a folder in place; its items follow'),
  'delete-folder': write('Delete a folder, moving its items and subfolders up to its parent'),
};

/** Filing within one tier, shared by every collection. */
export const ITEM_FILING_OPS = {
  'move-items': write('Move items into another folder of the same store'),
  'copy-items': write('Copy items into another folder of the same store'),
  duplicate: write('Make a copy of one item beside it'),
} as const satisfies ActionSet<'move-items' | 'copy-items' | 'duplicate'>;

/** Moving or copying an item between tiers (on the General collections). */
export const TIER_TRANSFER_OPS = {
  'move-to-tier': write('Move an item to another tier\'s store'),
  'copy-to-tier': write('Copy an item to another tier\'s store'),
} as const satisfies ActionSet<'move-to-tier' | 'copy-to-tier'>;

export type TierTransferAction = keyof typeof TIER_TRANSFER_OPS;

/**
 * The extra action names one tier's collection route adds to its family's
 * table (each family describes the extras it knows), and whether the route is
 * the character tier, whose list reads more of the query.
 */
export interface CollectionExtras<G extends string, Po extends string> {
  readonly get?: readonly G[];
  readonly post?: readonly Po[];
  readonly character?: boolean;
}

/** The named entries of a family's extras table. */
export function pick<K extends string>(table: { readonly [N in K]: OperationSpec }, names: readonly K[] | undefined): ActionSet<K> {
  return Object.fromEntries((names ?? []).map((name) => [name, table[name]])) as ActionSet<K>;
}
