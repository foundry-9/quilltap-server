/**
 * The `/api/v1/help-chats` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const helpChats = defineResource({
  name: 'help-chats',
  routes: {
    '/api/v1/help-chats': {
      GET: { default: {}, actions: { eligibility: {} } },
      POST: { default: {} },
    },
    '/api/v1/help-chats/[id]': {
      GET: { default: {} },
      PATCH: { default: {}, actions: { 'update-context': {} } },
      DELETE: { default: {} },
    },
    '/api/v1/help-chats/[id]/messages': {
      GET: { default: {} },
      POST: { default: {} },
    },
  },
});
