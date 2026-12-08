/**
 * The `/api/v1/calliope` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const calliope = defineResource({
  name: 'calliope',
  routes: {
    '/api/v1/calliope': {
      GET: { default: {} },
      POST: { default: {}, actions: { upload: {}, 'discard-upload': {} } },
    },
    '/api/v1/calliope/[id]': {
      GET: { default: {} },
      POST: { actions: { keep: {}, try: {}, discard: {} } },
      PATCH: { default: {}, actions: { 'set-model': {} } },
      DELETE: { default: {} },
    },
    '/api/v1/calliope/[id]/messages': {
      GET: { default: {} },
      POST: { default: {} },
    },
  },
});
