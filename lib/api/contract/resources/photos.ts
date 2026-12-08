/**
 * The `/api/v1/photos` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const photos = defineResource({
  name: 'photos',
  routes: {
    '/api/v1/photos': {
      GET: { default: {}, actions: { albums: {} } },
      POST: { default: {} },
    },
    '/api/v1/photos/[id]': {
      GET: { default: {} },
      DELETE: { default: {} },
    },
  },
});
