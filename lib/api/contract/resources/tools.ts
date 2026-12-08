/**
 * The `/api/v1/tools` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const tools = defineResource({
  name: 'tools',
  routes: {
    '/api/v1/tools': {
      GET: { default: {} },
    },
  },
});
