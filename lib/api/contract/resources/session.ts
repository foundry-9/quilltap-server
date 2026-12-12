/**
 * The `/api/v1/session` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, read } from '../define';

export const session = defineResource({
  name: 'session',
  summary: 'The current session: always the instance\'s single user',
  routes: {
    '/api/v1/session': {
      GET: { default: read('Get the current session\'s user and expiry') },
    },
  },
});
