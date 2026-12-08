/**
 * The `/api/v1/connection-profiles` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const connectionProfiles = defineResource({
  name: 'connection-profiles',
  routes: {
    '/api/v1/connection-profiles': {
      GET: { default: {} },
      POST: { default: {}, actions: { 'test-connection': {}, 'test-message': {}, reorder: {}, 'reset-sort': {}, 'auto-configure': {} } },
    },
    '/api/v1/connection-profiles/[id]': {
      GET: { default: {}, actions: { 'get-tags': {} } },
      POST: { actions: { 'add-tag': {}, 'remove-tag': {}, 'auto-configure': {} } },
      PUT: { default: {} },
      DELETE: { default: {} },
    },
  },
});
