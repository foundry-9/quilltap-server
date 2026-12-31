/**
 * The `/api/v1/custom-tools` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, read } from '../define';

export const customTools = defineResource({
  name: 'custom-tools',
  houseName: 'Pascal the Croupier',
  summary: "Pascal's Workbench: custom tool definitions kept in document stores, and the bench that tests them",
  routes: {
    '/api/v1/custom-tools': {
      GET: {
        default: read('List every custom tool definition in every store that may be read, valid or broken, with attachment badges'),
        actions: {
          destinations: read('List the stores a definition can be saved to, grouped by what each is attached to'),
        },
      },
      POST: {
        actions: {
          preview: read('Dry-run a definition once and return its outcome; writes nothing; may call the LLM provider when asked to consult live'),
          audit: read('Run a definition ten thousand times against fixed inputs and report where the outcomes landed'),
        },
      },
    },
  },
});
