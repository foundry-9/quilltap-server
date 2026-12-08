/**
 * The folder actions every tiered item collection answers (Wardrobe, the
 * Inventory, the Atlas, Disguises): `itemFolderActionHandlers` in
 * `lib/mount-index/item-folder-routes.ts` builds their handlers, and each
 * collection family below declares them through this list.
 */
export const ITEM_FOLDER_ACTIONS = ['create-folder', 'rename-folder', 'delete-folder'] as const;

export type ItemFolderAction = (typeof ITEM_FOLDER_ACTIONS)[number];

/** The extra action names one tier's collection route adds to its family's table. */
export interface CollectionExtras<G extends string, Po extends string> {
  readonly get?: readonly G[];
  readonly post?: readonly Po[];
}
