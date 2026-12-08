/**
 * The `/api/v1/tags` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const tags = defineResource({
  name: 'tags',
  routes: {
    '/api/v1/tags': {
      GET: { default: {} },
      POST: { default: {} },
    },
    '/api/v1/tags/[id]': {
      GET: { default: {} },
      PUT: { default: {} },
      DELETE: { default: {} },
    },
  },
});
