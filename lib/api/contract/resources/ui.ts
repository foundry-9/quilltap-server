/**
 * The `/api/v1/ui` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const ui = defineResource({
  name: 'ui',
  routes: {
    '/api/v1/ui/search': {
      GET: { default: {} },
    },
  },
});
