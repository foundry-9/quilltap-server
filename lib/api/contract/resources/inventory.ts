/**
 * The `/api/v1/inventory` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';
import { inventoryCollectionRoute, inventoryItemRoute } from '../families/inventory';
import { itemImagesRoute } from '../families/item-images';

export const inventory = defineResource({
  name: 'inventory',
  houseName: 'the Inventory',
  summary: 'The Inventory at Quilltap General: objects and archetypes, their folders and pictures',
  routes: {
    '/api/v1/inventory': inventoryCollectionRoute({ post: ['move-to-tier', 'copy-to-tier'] }),
    '/api/v1/inventory/[itemId]': inventoryItemRoute(),
    '/api/v1/inventory/[itemId]/images': itemImagesRoute(),
  },
});
