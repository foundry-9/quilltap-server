/**
 * The `/api/v1/prompt-templates` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const promptTemplates = defineResource({
  name: 'prompt-templates',
  routes: {
    '/api/v1/prompt-templates': {
      GET: { default: {} },
      POST: { default: {} },
    },
    '/api/v1/prompt-templates/[id]': {
      GET: { default: {} },
      PUT: { default: {} },
      DELETE: { default: {} },
    },
  },
});
