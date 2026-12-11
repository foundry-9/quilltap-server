/**
 * The `/api/v1/tools` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, read } from '../define';
import { listToolsQuery } from '../schemas/tools';

export const tools = defineResource({
  name: 'tools',
  summary: 'The LLM tools a chat can enable: built-in and plugin-provided',
  routes: {
    '/api/v1/tools': {
      GET: {
        default: read('List built-in and plugin tools, with availability for a chat and parameter schemas on request', {
          query: listToolsQuery,
          response: 'ToolListResponse',
        }),
      },
    },
  },
});
