/**
 * The `/api/v1/messages` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const messages = defineResource({
  name: 'messages',
  routes: {
    '/api/v1/messages': {
      GET: { default: {}, actions: { transcript: {} } },
      POST: { default: {} },
    },
    '/api/v1/messages/[id]': {
      GET: { default: {}, actions: { 'edit-impact': {} } },
      POST: { actions: { swipe: {}, reattribute: {} } },
      PUT: { default: {} },
      DELETE: { default: {} },
    },
  },
});
