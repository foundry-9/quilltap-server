/**
 * Route shapes for The Atlas's tiered routes, built by
 * `lib/atlas/routes/atlas-route-factory.ts`.
 */
import { actionNames, type ActionSet, type OperationSpec } from '../define';
import { ITEM_FOLDER_ACTIONS, type CollectionExtras, type ItemFolderAction } from './item-folders';

export type AtlasCollectionRoute<G extends string = never, Po extends string = never> = {
  readonly GET: { readonly default: OperationSpec; readonly actions: ActionSet<'folders' | 'overlaps' | G> };
  readonly POST: {
    readonly default: OperationSpec;
    readonly actions: ActionSet<ItemFolderAction | 'move-items' | 'copy-items' | 'duplicate' | Po>;
  };
};

/** `…/atlas`: a tier's entries, plus the actions only that tier's route adds. */
export function atlasCollectionRoute<G extends string = never, Po extends string = never>(
  extra: CollectionExtras<G, Po> = {},
): AtlasCollectionRoute<G, Po> {
  return {
    GET: { default: {}, actions: actionNames(['folders', 'overlaps', ...(extra.get ?? [])]) },
    POST: {
      default: {},
      actions: actionNames([...ITEM_FOLDER_ACTIONS, 'move-items', 'copy-items', 'duplicate', ...(extra.post ?? [])]),
    },
  };
}

/** `…/atlas/[entryId]`: one entry; no actions. */
export function atlasItemRoute() {
  return { GET: { default: {} }, PUT: { default: {} }, DELETE: { default: {} } } as const;
}
