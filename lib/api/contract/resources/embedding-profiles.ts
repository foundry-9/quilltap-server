/**
 * The `/api/v1/embedding-profiles` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const embeddingProfiles = defineResource({
  name: 'embedding-profiles',
  routes: {
    '/api/v1/embedding-profiles': {
      GET: { default: {}, actions: { 'list-models': {}, 'fetch-models': {}, 'list-providers': {} } },
      POST: { default: {}, actions: { test: {} } },
    },
    '/api/v1/embedding-profiles/[id]': {
      GET: { default: {} },
      POST: { actions: { refit: {}, reindex: {}, reapply: {} } },
      PUT: { default: {} },
      DELETE: { default: {} },
    },
  },
});
