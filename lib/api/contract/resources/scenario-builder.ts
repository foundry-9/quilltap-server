/**
 * The `/api/v1/scenario-builder` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const scenarioBuilder = defineResource({
  name: 'scenario-builder',
  routes: {
    '/api/v1/scenario-builder': {
      GET: { actions: { capabilities: {} } },
      POST: { actions: { build: {} } },
    },
  },
});
