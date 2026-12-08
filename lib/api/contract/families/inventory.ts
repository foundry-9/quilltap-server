/**
 * Route shapes for the Inventory's tiered routes, built by
 * `lib/inventory/routes/inventory-route-factory.ts`.
 */
import { actionNames, type ActionSet, type OperationSpec } from '../define';
import { ITEM_FOLDER_ACTIONS, type CollectionExtras, type ItemFolderAction } from './item-folders';

export type InventoryCollectionRoute<G extends string = never, Po extends string = never> = {
  readonly GET: { readonly default: OperationSpec; readonly actions: ActionSet<'folders' | 'archetypes' | G> };
  readonly POST: {
    readonly default: OperationSpec;
    readonly actions: ActionSet<'instantiate' | ItemFolderAction | 'move-items' | 'copy-items' | 'duplicate' | Po>;
  };
};

/** `…/inventory`: a tier's items, plus the actions only that tier's route adds. */
export function inventoryCollectionRoute<G extends string = never, Po extends string = never>(
  extra: CollectionExtras<G, Po> = {},
): InventoryCollectionRoute<G, Po> {
  return {
    GET: { default: {}, actions: actionNames(['folders', 'archetypes', ...(extra.get ?? [])]) },
    POST: {
      default: {},
      actions: actionNames([
        'instantiate',
        ...ITEM_FOLDER_ACTIONS,
        'move-items',
        'copy-items',
        'duplicate',
        ...(extra.post ?? []),
      ]),
    },
  };
}

export type InventoryItemRoute = ReturnType<typeof inventoryItemRoute>;

/** `…/inventory/[itemId]`: one item. */
export function inventoryItemRoute() {
  return {
    GET: { default: {}, actions: { dependents: {} } },
    PUT: { default: {}, actions: { 'clear-override': {}, detach: {} } },
    DELETE: { default: {} },
  } as const;
}
