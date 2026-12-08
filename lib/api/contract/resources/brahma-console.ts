/**
 * The `/api/v1/brahma-console` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const brahmaConsole = defineResource({
  name: 'brahma-console',
  routes: {
    '/api/v1/brahma-console': {
      GET: { default: {} },
      POST: { default: {}, actions: { upload: {}, 'discard-upload': {} } },
    },
    '/api/v1/brahma-console/[id]': {
      GET: { default: {} },
      POST: { actions: { 'save-output': {} } },
      PATCH: { default: {}, actions: { 'set-model': {}, 'set-context': {} } },
      DELETE: { default: {} },
    },
    '/api/v1/brahma-console/[id]/messages': {
      GET: { default: {} },
      POST: { default: {} },
    },
  },
});
