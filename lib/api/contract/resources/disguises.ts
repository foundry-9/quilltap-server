/**
 * The `/api/v1/disguises` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';
import { disguiseCollectionRoute, disguiseItemRoute } from '../families/disguises';
import { itemImagesRoute } from '../families/item-images';

export const disguises = defineResource({
  name: 'disguises',
  summary: 'Disguises at Quilltap General: faces a character can wear in a chat, their folders, portraits and held mail',
  routes: {
    '/api/v1/disguises': disguiseCollectionRoute({ post: ['move-to-tier', 'copy-to-tier'] }),
    '/api/v1/disguises/[disguiseId]': disguiseItemRoute(),
    '/api/v1/disguises/[disguiseId]/images': itemImagesRoute(),
  },
});
