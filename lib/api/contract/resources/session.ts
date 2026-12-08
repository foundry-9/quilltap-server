/**
 * The `/api/v1/session` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const session = defineResource({
  name: 'session',
  routes: {
    '/api/v1/session': {
      GET: { default: {} },
    },
  },
});
