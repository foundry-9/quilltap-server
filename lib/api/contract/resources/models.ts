/**
 * The `/api/v1/models` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const models = defineResource({
  name: 'models',
  routes: {
    '/api/v1/models': {
      GET: { default: {} },
      POST: { default: {}, actions: { 'server-state': {}, load: {}, unload: {}, download: {}, remove: {} } },
    },
  },
});
