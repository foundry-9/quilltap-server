/**
 * The `/api/v1/files` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const files = defineResource({
  name: 'files',
  routes: {
    '/api/v1/files': {
      GET: { default: {} },
      POST: { actions: { upload: {} } },
    },
    '/api/v1/files/[id]': {
      GET: { default: {}, actions: { thumbnail: {} } },
      DELETE: { default: {} },
    },
    '/api/v1/files/proxy/[...key]': {
      GET: { default: {} },
    },
  },
});
