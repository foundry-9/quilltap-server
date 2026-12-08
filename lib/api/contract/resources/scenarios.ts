/**
 * The `/api/v1/scenarios` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';
import { scenarioItemRoute } from '../families/scenarios';

export const scenarios = defineResource({
  name: 'scenarios',
  routes: {
    '/api/v1/scenarios': {
      GET: { default: {}, actions: { everywhere: {}, read: {} } },
      POST: { default: {} },
    },
    '/api/v1/scenarios/[scenarioPath]': scenarioItemRoute(),
  },
});
