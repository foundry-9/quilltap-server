/**
 * The `/api/v1/terminals` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const terminals = defineResource({
  name: 'terminals',
  routes: {
    '/api/v1/terminals': {
      GET: { default: {} },
      POST: { default: {} },
    },
    '/api/v1/terminals/[id]': {
      GET: { default: {} },
      POST: { default: {}, actions: { kill: {}, signal: {}, write: {} } },
      DELETE: { default: {} },
    },
  },
});
