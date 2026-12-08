/**
 * The `/api/v1/api-keys` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const apiKeys = defineResource({
  name: 'api-keys',
  routes: {
    '/api/v1/api-keys': {
      GET: { default: {} },
      POST: { default: {}, actions: { 'auto-associate': {}, export: {}, import: {}, 'import-preview': {} } },
    },
    '/api/v1/api-keys/[id]': {
      GET: { default: {} },
      POST: { actions: { test: {} } },
      PUT: { default: {} },
      DELETE: { default: {} },
    },
  },
});
