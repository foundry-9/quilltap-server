/**
 * The `/api/v1/providers` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const providers = defineResource({
  name: 'providers',
  routes: {
    '/api/v1/providers': {
      GET: { default: {} },
    },
  },
});
