/**
 * The `/api/v1/llm-logs` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, destructive, read } from '../define';
import { listLlmLogsQuery } from '../schemas/llm-logs';

export const llmLogs = defineResource({
  name: 'llm-logs',
  summary: 'Logs of the requests sent to LLM providers and their responses',
  routes: {
    '/api/v1/llm-logs': {
      GET: { default: read('List LLM logs by message, chat, character, type or standalone, paginated', { query: listLlmLogsQuery, response: 'LLMLogListResponse' }) },
    },
    '/api/v1/llm-logs/[id]': {
      GET: { default: read('Get one LLM log') },
      DELETE: { default: destructive('Delete one LLM log') },
    },
  },
});
