/**
 * The `/api/v1/chat-files` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const chatFiles = defineResource({
  name: 'chat-files',
  routes: {
    '/api/v1/chat-files/[id]': {
      POST: { default: {}, actions: { tag: {} } },
      DELETE: { default: {} },
    },
  },
});
