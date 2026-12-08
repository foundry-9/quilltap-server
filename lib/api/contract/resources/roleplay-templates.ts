/**
 * The `/api/v1/roleplay-templates` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const roleplayTemplates = defineResource({
  name: 'roleplay-templates',
  routes: {
    '/api/v1/roleplay-templates': {
      GET: { default: {} },
      POST: { default: {} },
    },
    '/api/v1/roleplay-templates/[id]': {
      GET: { default: {} },
      PUT: { default: {} },
      DELETE: { default: {} },
    },
  },
});
