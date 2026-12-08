/**
 * The `/api/v1/wardrobe` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';
import { wardrobeCollectionRoute, wardrobeItemRoute } from '../families/wardrobe';
import { itemImagesRoute } from '../families/item-images';

export const wardrobe = defineResource({
  name: 'wardrobe',
  routes: {
    '/api/v1/wardrobe': wardrobeCollectionRoute({ get: ['analyze-image', 'design-defaults'], post: ['analyze-image', 'design-from-instructions', 'preview-avatar', 'move-to-tier', 'copy-to-tier'] }),
    '/api/v1/wardrobe/[itemId]': wardrobeItemRoute(),
    '/api/v1/wardrobe/[itemId]/images': itemImagesRoute({ post: ['link-image'] }),
  },
});
