/**
 * Route shapes for the Disguises' tiered routes, built by
 * `lib/disguises/routes/disguise-route-factory.ts`.
 */
import { destructive, read, write, type ActionSet, type OperationSpec } from '../define';
import { discardHeldMailSchema, includeArchivedQuery, projectContextQuery } from '../schemas/item-families';
import {
  FOLDERS_OP,
  ITEM_FILING_OPS,
  ITEM_FOLDER_OPS,
  TIER_TRANSFER_OPS,
  pick,
  type CollectionExtras,
  type ItemFolderAction,
} from './item-folders';

/** The extra GET actions a Disguises route may add (the character's). */
const DISGUISE_GET_EXTRAS = {
  reach: read('List the disguises the character can wear, from every tier it reaches', { query: projectContextQuery }),
} as const satisfies ActionSet<string>;

/** The extra POST actions a Disguises route may add (General's). */
const DISGUISE_POST_EXTRAS = { ...TIER_TRANSFER_OPS } as const satisfies ActionSet<string>;

export type DisguiseGetExtra = keyof typeof DISGUISE_GET_EXTRAS;
export type DisguisePostExtra = keyof typeof DISGUISE_POST_EXTRAS;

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
export function disguiseCollectionRoute<G extends DisguiseGetExtra = never, Po extends DisguisePostExtra = never>(
  extra: CollectionExtras<G, Po> = {},
): DisguiseCollectionRoute<G, Po> {
  return {
    GET: {
      default: read('List the tier\'s disguises', { query: includeArchivedQuery }),
      actions: { folders: FOLDERS_OP, ...pick(DISGUISE_GET_EXTRAS, extra.get) },
    },
    POST: {
      default: write('Create a disguise in the tier\'s store'),
      actions: {
        ...ITEM_FOLDER_OPS,
        ...ITEM_FILING_OPS,
        'copy-from-character': write('Copy a disguise from a character\'s vault into this tier'),
        ...pick(DISGUISE_POST_EXTRAS, extra.post),
      },
    },
  };
}

export type DisguiseItemRoute = ReturnType<typeof disguiseItemRoute>;

/** `…/disguises/[disguiseId]`: one disguise, and the mail held for it. */
export function disguiseItemRoute() {
  return {
    GET: {
      default: read('Get one disguise'),
      actions: { 'held-mail': read('List the letters held for the disguise, oldest first') },
    },
    PUT: { default: write('Update a disguise; `archived` archives it, `imageFileId` picks its current portrait') },
    DELETE: { default: destructive('Delete a disguise with its portraits and held mail') },
    POST: {
      actions: {
        'discard-held-mail': destructive('Discard letters held for the disguise, or all of them', { input: discardHeldMailSchema }),
      },
    },
  } as const;
}
