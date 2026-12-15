/**
 * Route shapes for The Atlas's tiered routes, built by
 * `lib/atlas/routes/atlas-route-factory.ts`.
 */
import { destructive, read, write, type ActionSet, type OperationSpec } from '../define';
import {
  atlasLoreDefaultsQuery,
  atlasLorebookExportQuery,
  importAtlasLorebookSchema,
  importCardLorebookSchema,
  includeArchivedQuery,
} from '../schemas/item-families';
import {
  FOLDERS_OP,
  ITEM_FILING_OPS,
  ITEM_FOLDER_OPS,
  TIER_TRANSFER_OPS,
  pick,
  type CollectionExtras,
  type ItemFolderAction,
} from './item-folders';

/** The extra GET actions an Atlas route may add (General's; a character's). */
const ATLAS_GET_EXTRAS = {
  'lore-defaults': read('The Brahma profile a lore draft filed in the named tier would use', { query: atlasLoreDefaultsQuery }),
  'card-lorebook': read('Whether the character\'s imported SillyTavern card carried a lorebook, its name and entry count'),
} as const satisfies ActionSet<string>;

/** The extra POST actions an Atlas route may add (General's). */
const ATLAS_POST_EXTRAS = {
  ...TIER_TRANSFER_OPS,
  'draft-from-lore': read('Stream Brahma\'s draft of an entry from lore; calls the LLM provider; files nothing', { returns: 'sse' }),
  'import-card-lorebook': write('File the lorebook the character\'s imported SillyTavern card carried as Atlas entries in the character\'s tier', {
    input: importCardLorebookSchema,
  }),
} as const satisfies ActionSet<string>;

export type AtlasGetExtra = keyof typeof ATLAS_GET_EXTRAS;
export type AtlasPostExtra = keyof typeof ATLAS_POST_EXTRAS;

export type AtlasCollectionRoute<G extends string = never, Po extends string = never> = {
  readonly GET: { readonly default: OperationSpec; readonly actions: ActionSet<'folders' | 'overlaps' | 'export-lorebook' | G> };
  readonly POST: {
    readonly default: OperationSpec;
    readonly actions: ActionSet<ItemFolderAction | 'move-items' | 'copy-items' | 'duplicate' | 'import-lorebook' | Po>;
  };
};

/** `…/atlas`: a tier's entries, plus the actions only that tier's route adds. */
export function atlasCollectionRoute<G extends AtlasGetExtra = never, Po extends AtlasPostExtra = never>(
  extra: CollectionExtras<G, Po> = {},
): AtlasCollectionRoute<G, Po> {
  return {
    GET: {
      default: read('List the tier\'s Atlas entries', { query: includeArchivedQuery }),
      actions: {
        folders: FOLDERS_OP,
        overlaps: read('The terms the tier\'s entries share with other reachable entries or with characters'),
        'export-lorebook': read('The tier\'s entries (or one folder\'s) as a SillyTavern World Info file', { query: atlasLorebookExportQuery }),
        ...pick(ATLAS_GET_EXTRAS, extra.get),
      },
    },
    POST: {
      default: write('Create an Atlas entry in the tier\'s store'),
      actions: {
        ...ITEM_FOLDER_OPS,
        ...ITEM_FILING_OPS,
        'import-lorebook': write('File a SillyTavern World Info file or character book as Atlas entries in the tier', {
          input: importAtlasLorebookSchema,
        }),
        ...pick(ATLAS_POST_EXTRAS, extra.post),
      },
    },
  };
}

/** `…/atlas/[entryId]`: one entry; no actions. */
export function atlasItemRoute() {
  return {
    GET: { default: read('Get one Atlas entry') },
    PUT: { default: write('Update an Atlas entry; `archived` archives it, `imageFileId` picks its current picture') },
    DELETE: { default: destructive('Delete an Atlas entry') },
  } as const;
}
