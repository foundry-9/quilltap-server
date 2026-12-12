/**
 * Route shapes for the Wardrobe's tiered routes, built by
 * `lib/wardrobe/routes/wardrobe-route-factory.ts`.
 */
import { destructive, read, write, type ActionSet, type OperationSpec } from '../define';
import { characterPoolListQuery, includeArchivedQuery } from '../schemas/item-families';
import {
  FOLDERS_OP,
  ITEM_FILING_OPS,
  ITEM_FOLDER_OPS,
  TIER_TRANSFER_OPS,
  pick,
  type CollectionExtras,
  type ItemFolderAction,
} from './item-folders';

type WardrobePostAction =
  | 'instructions'
  | ItemFolderAction
  | 'move-items'
  | 'copy-items'
  | 'duplicate'
  | 'pronoun-guidance'
  | 'optimize-image-prompts'
  | 'apply-image-prompts';

/** The extra GET actions a Wardrobe route may add (General's). */
const WARDROBE_GET_EXTRAS = {
  'analyze-image': read('List the vision profiles an image analysis may use, and the default one'),
  'design-defaults': read('The usual model and web reach for Import from Instructions'),
} as const satisfies ActionSet<string>;

/** The extra POST actions a Wardrobe route may add (General's). */
const WARDROBE_POST_EXTRAS = {
  'analyze-image': read('Propose wardrobe items from a picture; calls the LLM provider (vision); saves nothing'),
  'design-from-instructions': read('Stream a design of pieces and an outfit from a written brief; calls the LLM provider; saves nothing', {
    returns: 'sse',
  }),
  'preview-avatar': write('Generate a one-off avatar for an outfit snapshot and save it as an image file; calls the image provider'),
  ...TIER_TRANSFER_OPS,
} as const satisfies ActionSet<string>;

export type WardrobeGetExtra = keyof typeof WARDROBE_GET_EXTRAS;
export type WardrobePostExtra = keyof typeof WARDROBE_POST_EXTRAS;

export type WardrobeCollectionRoute<G extends string = never, Po extends string = never> = {
  readonly GET: { readonly default: OperationSpec; readonly actions: ActionSet<'instructions' | 'folders' | G> };
  readonly POST: { readonly default: OperationSpec; readonly actions: ActionSet<WardrobePostAction | Po> };
};

/** `…/wardrobe`: a tier's items, plus the actions only that tier's route adds. */
export function wardrobeCollectionRoute<G extends WardrobeGetExtra = never, Po extends WardrobePostExtra = never>(
  extra: CollectionExtras<G, Po> = {},
): WardrobeCollectionRoute<G, Po> {
  return {
    GET: {
      default: extra.character
        ? read('List the character\'s wardrobe items; `shared=true` lists every item the character can reach, tagged by tier', {
            query: characterPoolListQuery,
          })
        : read('List the tier\'s wardrobe items', { query: includeArchivedQuery }),
      actions: {
        instructions: read('Read the tier\'s dressing instructions'),
        folders: FOLDERS_OP,
        ...pick(WARDROBE_GET_EXTRAS, extra.get),
      },
    },
    POST: {
      default: write('Create a wardrobe item or outfit in the tier\'s store'),
      actions: {
        instructions: write('Write or clear the tier\'s dressing instructions'),
        ...ITEM_FOLDER_OPS,
        ...ITEM_FILING_OPS,
        'pronoun-guidance': write('Change the pronoun guidance on several items, and optionally their components'),
        'optimize-image-prompts': read('Review the tier\'s own items\' image prompts and recommend changes; calls the LLM provider'),
        'apply-image-prompts': write('Write the chosen image-prompt recommendations to the items'),
        ...pick(WARDROBE_POST_EXTRAS, extra.post),
      },
    },
  };
}

export type WardrobeItemRoute = ReturnType<typeof wardrobeItemRoute>;

/** `…/wardrobe/[itemId]`: one item. */
export function wardrobeItemRoute() {
  return {
    GET: {
      default: read('Get one wardrobe item'),
      actions: { 'wear-history': read('Who wore the item, how often, and where last') },
    },
    PUT: { default: write('Update a wardrobe item; `archived` archives it') },
    DELETE: { default: destructive('Delete a wardrobe item') },
  } as const;
}
