/**
 * The `/api/v1/llm-logs` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const llmLogs = defineResource({
  name: 'llm-logs',
  routes: {
    '/api/v1/llm-logs': {
      GET: { default: {} },
    },
    '/api/v1/llm-logs/[id]': {
      GET: { default: {} },
      DELETE: { default: {} },
    },
  },
});
