/**
 * The `/api/v1/custom-tools` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const customTools = defineResource({
  name: 'custom-tools',
  routes: {
    '/api/v1/custom-tools': {
      GET: { default: {}, actions: { destinations: {} } },
      POST: { actions: { preview: {}, audit: {} } },
    },
  },
});
