/**
 * Route shapes for the Inventory's tiered routes, built by
 * `lib/inventory/routes/inventory-route-factory.ts`.
 */
import { destructive, read, write, type ActionSet, type OperationSpec } from '../define';
import {
  characterPoolListQuery,
  includeArchivedQuery,
  inventoryDeleteQuery,
  projectContextQuery,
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

/** The extra POST actions an Inventory route may add (General's). */
const INVENTORY_POST_EXTRAS = { ...TIER_TRANSFER_OPS } as const satisfies ActionSet<string>;

/** No Inventory route adds a GET action. */
type InventoryGetExtra = never;
export type InventoryPostExtra = keyof typeof INVENTORY_POST_EXTRAS;

export type InventoryCollectionRoute<G extends string = never, Po extends string = never> = {
  readonly GET: { readonly default: OperationSpec; readonly actions: ActionSet<'folders' | 'archetypes' | G> };
  readonly POST: {
    readonly default: OperationSpec;
    readonly actions: ActionSet<'instantiate' | ItemFolderAction | 'move-items' | 'copy-items' | 'duplicate' | Po>;
  };
};

/** `…/inventory`: a tier's items, plus the actions only that tier's route adds. */
export function inventoryCollectionRoute<G extends InventoryGetExtra = never, Po extends InventoryPostExtra = never>(
  extra: CollectionExtras<G, Po> = {},
): InventoryCollectionRoute<G, Po> {
  return {
    GET: {
      default: extra.character
        ? read('List the character\'s Inventory objects, resolved; `shared=true` lists every object the character can reach, tagged by tier', {
            query: characterPoolListQuery,
          })
        : read('List the tier\'s Inventory objects, resolved', { query: includeArchivedQuery }),
      actions: {
        folders: FOLDERS_OP,
        archetypes: read('List the archetypes reachable from this tier, for the instantiate picker', { query: projectContextQuery }),
      },
    },
    POST: {
      default: write('Create an Inventory object in the tier\'s store', { query: projectContextQuery }),
      actions: {
        instantiate: write('Make an instance of an archetype in the tier\'s store'),
        ...ITEM_FOLDER_OPS,
        ...ITEM_FILING_OPS,
        ...pick(INVENTORY_POST_EXTRAS, extra.post),
      },
    },
  };
}

export type InventoryItemRoute = ReturnType<typeof inventoryItemRoute>;

/** `…/inventory/[itemId]`: one item. */
export function inventoryItemRoute() {
  return {
    GET: {
      default: read('Get one Inventory object, resolved'),
      actions: { dependents: read('List the instances made from an archetype') },
    },
    PUT: {
      default: write('Update an Inventory object; `archived` archives it', { query: projectContextQuery }),
      actions: {
        'clear-override': write('Clear an instance\'s overrides of the named archetype fields'),
        detach: write('Detach an instance from its archetype, baking in the inherited fields'),
      },
    },
    DELETE: {
      default: destructive('Delete an Inventory object; `force=true` also detaches an archetype\'s instances', { query: inventoryDeleteQuery }),
    },
  } as const;
}
