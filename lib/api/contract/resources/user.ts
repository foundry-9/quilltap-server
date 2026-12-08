/**
 * The `/api/v1/user` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const user = defineResource({
  name: 'user',
  routes: {
    '/api/v1/user/profile': {
      GET: { default: {}, actions: { 'theme-preference': {} } },
      PUT: { default: {}, actions: { 'theme-preference': {} } },
      PATCH: { actions: { 'set-avatar': {} } },
    },
  },
});
