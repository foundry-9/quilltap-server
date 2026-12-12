/**
 * The `/api/v1/atlas` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';
import { atlasCollectionRoute, atlasItemRoute } from '../families/atlas';
import { itemImagesRoute } from '../families/item-images';

export const atlas = defineResource({
  name: 'atlas',
  houseName: 'The Atlas',
  summary: 'The Atlas at Quilltap General: named things that are not characters, their folders and pictures',
  routes: {
    '/api/v1/atlas': atlasCollectionRoute({ get: ['lore-defaults'], post: ['move-to-tier', 'copy-to-tier', 'draft-from-lore'] }),
    '/api/v1/atlas/[entryId]': atlasItemRoute(),
    '/api/v1/atlas/[entryId]/images': itemImagesRoute(),
  },
});
