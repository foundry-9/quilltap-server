/**
 * The `/api/health` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, read } from '../define';

export const health = defineResource({
  name: 'health',
  summary: 'The health check for monitoring (outside /api/v1, unwrapped, takes no actions)',
  routes: {
    '/api/health': {
      GET: { default: read('Check the database, file storage and table structure; 200 when start-up has finished and all are healthy, 423 while locked, 409 for an instance-lock conflict, a version block or a missing or empty database file, with the reason in errorMessage, 503 otherwise') },
    },
  },
});
