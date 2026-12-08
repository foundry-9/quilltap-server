/**
 * The `/api/v1/search-replace` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const searchReplace = defineResource({
  name: 'search-replace',
  routes: {
    '/api/v1/search-replace': {
      GET: { default: {}, actions: { 'global-progress': {}, 'global-status': {} } },
      POST: { default: {}, actions: { execute: {}, preview: {}, 'global-execute': {}, 'global-preview': {}, 'global-stop': {} } },
    },
  },
});
