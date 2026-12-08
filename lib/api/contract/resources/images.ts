/**
 * The `/api/v1/images` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const images = defineResource({
  name: 'images',
  routes: {
    '/api/v1/images': {
      GET: { default: {} },
      POST: { default: {}, actions: { generate: {} } },
    },
    '/api/v1/images/[id]': {
      GET: { default: {} },
      POST: { actions: { 'add-tag': {}, 'remove-tag': {} } },
      DELETE: { default: {} },
    },
  },
});
