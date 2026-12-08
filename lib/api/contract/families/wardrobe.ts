/**
 * Route shapes for the Wardrobe's tiered routes, built by
 * `lib/wardrobe/routes/wardrobe-route-factory.ts`.
 */
import { actionNames, type ActionSet, type OperationSpec } from '../define';
import { ITEM_FOLDER_ACTIONS, type CollectionExtras, type ItemFolderAction } from './item-folders';

type WardrobePostAction =
  | 'instructions'
  | ItemFolderAction
  | 'move-items'
  | 'copy-items'
  | 'duplicate'
  | 'pronoun-guidance'
  | 'optimize-image-prompts'
  | 'apply-image-prompts';

export type WardrobeCollectionRoute<G extends string = never, Po extends string = never> = {
  readonly GET: { readonly default: OperationSpec; readonly actions: ActionSet<'instructions' | 'folders' | G> };
  readonly POST: { readonly default: OperationSpec; readonly actions: ActionSet<WardrobePostAction | Po> };
};

/** `…/wardrobe`: a tier's items, plus the actions only that tier's route adds. */
export function wardrobeCollectionRoute<G extends string = never, Po extends string = never>(
  extra: CollectionExtras<G, Po> = {},
): WardrobeCollectionRoute<G, Po> {
  return {
    GET: { default: {}, actions: actionNames(['instructions', 'folders', ...(extra.get ?? [])]) },
    POST: {
      default: {},
      actions: actionNames<WardrobePostAction | Po>([
        'instructions',
        ...ITEM_FOLDER_ACTIONS,
        'move-items',
        'copy-items',
        'duplicate',
        'pronoun-guidance',
        'optimize-image-prompts',
        'apply-image-prompts',
        ...(extra.post ?? []),
      ]),
    },
  };
}

export type WardrobeItemRoute = ReturnType<typeof wardrobeItemRoute>;

/** `…/wardrobe/[itemId]`: one item. */
export function wardrobeItemRoute() {
  return {
    GET: { default: {}, actions: { 'wear-history': {} } },
    PUT: { default: {} },
    DELETE: { default: {} },
  } as const;
}
