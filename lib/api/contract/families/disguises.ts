/**
 * Route shapes for the Disguises' tiered routes, built by
 * `lib/disguises/routes/disguise-route-factory.ts`.
 */
import { actionNames, type ActionSet, type OperationSpec } from '../define';
import { ITEM_FOLDER_ACTIONS, type CollectionExtras, type ItemFolderAction } from './item-folders';

export type DisguiseCollectionRoute<G extends string = never, Po extends string = never> = {
  readonly GET: { readonly default: OperationSpec; readonly actions: ActionSet<'folders' | G> };
  readonly POST: {
    readonly default: OperationSpec;
    readonly actions: ActionSet<ItemFolderAction | 'move-items' | 'copy-items' | 'duplicate' | 'copy-from-character' | Po>;
  };
};

/**
 * `…/disguises`: a tier's disguises, plus the actions only that tier's route
 * adds. A character's collection adds `reach` to GET (the factory answers it
 * when the contract declares it).
 */
export function disguiseCollectionRoute<G extends string = never, Po extends string = never>(
  extra: CollectionExtras<G, Po> = {},
): DisguiseCollectionRoute<G, Po> {
  return {
    GET: { default: {}, actions: actionNames(['folders', ...(extra.get ?? [])]) },
    POST: {
      default: {},
      actions: actionNames([
        ...ITEM_FOLDER_ACTIONS,
        'move-items',
        'copy-items',
        'duplicate',
        'copy-from-character',
        ...(extra.post ?? []),
      ]),
    },
  };
}

export type DisguiseItemRoute = ReturnType<typeof disguiseItemRoute>;

/** `…/disguises/[disguiseId]`: one disguise, and the mail held for it. */
export function disguiseItemRoute() {
  return {
    GET: { default: {}, actions: { 'held-mail': {} } },
    PUT: { default: {} },
    DELETE: { default: {} },
    POST: { actions: { 'discard-held-mail': {} } },
  } as const;
}
