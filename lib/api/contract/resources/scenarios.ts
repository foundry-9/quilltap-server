/**
 * The `/api/v1/scenarios` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, read, write } from '../define';
import { scenarioItemRoute } from '../families/scenarios';
import { listScenariosQuery, readScenarioQuery } from '../schemas/scenarios';

export const scenarios = defineResource({
  name: 'scenarios',
  summary: "Scenario files in the Quilltap General store's Scenarios folder, and the catalogue of every scenario in the instance",
  routes: {
    '/api/v1/scenarios': {
      GET: {
        default: read("List General's scenarios with frontmatter parsed; archived ones only with includeArchived", { query: listScenariosQuery }),
        actions: {
          everywhere: read('List every scenario in the instance grouped by owner, with an excerpt instead of the body', { query: listScenariosQuery }),
          read: read('Get one scenario, body included, by its store and path', { query: readScenarioQuery }),
        },
      },
      POST: { default: write("Create a scenario file in General's Scenarios folder") },
    },
    '/api/v1/scenarios/[scenarioPath]': scenarioItemRoute(),
  },
});
