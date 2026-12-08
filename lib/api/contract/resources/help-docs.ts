/**
 * The `/api/v1/help-docs` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const helpDocs = defineResource({
  name: 'help-docs',
  routes: {
    '/api/v1/help-docs': {
      GET: { default: {}, actions: { 'chat-count': {}, search: {} } },
    },
    '/api/v1/help-docs/[id]': {
      GET: { default: {} },
    },
  },
});
