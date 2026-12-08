/**
 * Route shape for an item's images (`…/[itemId]/images` on the General Wardrobe,
 * Inventory, Atlas and Disguises), built by `lib/mount-index/item-images-route.ts`.
 */
import { actionNames, type ActionSet, type OperationSpec } from '../define';

type ItemImagesPostAction = 'generate' | 'upload' | 'set-current' | 'delete-image' | 'save-to-store';

export type ItemImagesRoute<Po extends string = never> = {
  readonly GET: { readonly default: OperationSpec; readonly actions: ActionSet<'save-targets'> };
  readonly POST: { readonly actions: ActionSet<ItemImagesPostAction | Po> };
};

/** The item's images; POST takes only actions. `post` names the actions one kind adds. */
export function itemImagesRoute<Po extends string = never>(extra: { readonly post?: readonly Po[] } = {}): ItemImagesRoute<Po> {
  return {
    GET: { default: {}, actions: actionNames(['save-targets']) },
    POST: {
      actions: actionNames<ItemImagesPostAction | Po>([
        'generate',
        'upload',
        'set-current',
        'delete-image',
        'save-to-store',
        ...(extra.post ?? []),
      ]),
    },
  };
}
