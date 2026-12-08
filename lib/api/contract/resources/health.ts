/**
 * The `/api/health` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const health = defineResource({
  name: 'health',
  routes: {
    '/api/health': {
      GET: { default: {} },
    },
  },
});
