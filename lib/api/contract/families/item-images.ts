/**
 * Route shape for an item's images (`…/[itemId]/images` on the General Wardrobe,
 * Inventory, Atlas and Disguises), built by `lib/mount-index/item-images-route.ts`.
 * Every operation names the item's container with `?scope=&id=`.
 */
import { destructive, read, write, type ActionSet, type OperationSpec } from '../define';
import {
  itemImageFileIdBodySchema,
  itemImagesContainerQuerySchema as query,
  itemImagesGenerateBodySchema,
} from '../schemas/item-families';

type ItemImagesPostAction = 'generate' | 'upload' | 'set-current' | 'delete-image' | 'save-to-store';

/** The extra POST actions one kind of item may add (the Wardrobe's). */
const ITEM_IMAGES_POST_EXTRAS = {
  'link-image': write('Give the item a picture by linking an existing image file', { query, input: itemImageFileIdBodySchema }),
} as const satisfies ActionSet<string>;

export type ItemImagesPostExtra = keyof typeof ITEM_IMAGES_POST_EXTRAS;

export type ItemImagesRoute<Po extends string = never> = {
  readonly GET: { readonly default: OperationSpec; readonly actions: ActionSet<'save-targets'> };
  readonly POST: { readonly actions: ActionSet<ItemImagesPostAction | Po> };
};

/** The item's images; POST takes only actions. `post` names the actions one kind adds. */
export function itemImagesRoute<Po extends ItemImagesPostExtra = never>(extra: { readonly post?: readonly Po[] } = {}): ItemImagesRoute<Po> {
  const postExtras = Object.fromEntries((extra.post ?? []).map((name) => [name, ITEM_IMAGES_POST_EXTRAS[name]])) as ActionSet<Po>;
  return {
    GET: {
      default: read('List the item\'s pictures, newest first, and which is current', { query }),
      actions: { 'save-targets': read('List the stores the viewer\'s Save may file a copy of a picture in', { query }) },
    },
    POST: {
      actions: {
        generate: write('Generate a picture of the item and make it current; calls the image provider', {
          query,
          input: itemImagesGenerateBodySchema,
        }),
        upload: write('Upload a picture for the item (multipart) and make it current', { query }),
        'set-current': write('Make one of the item\'s pictures its current one', { query, input: itemImageFileIdBodySchema }),
        'delete-image': destructive('Delete one of the item\'s pictures', { query, input: itemImageFileIdBodySchema }),
        'save-to-store': write('File a copy of one of the item\'s pictures in a store\'s photos', { query }),
        ...postExtras,
      },
    },
  };
}
