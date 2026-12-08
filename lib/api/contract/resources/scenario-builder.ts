/**
 * The `/api/v1/scenario-builder` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, read } from '../define';

export const scenarioBuilder = defineResource({
  name: 'scenario-builder',
  houseName: 'The Host',
  summary: 'The Scenario Builder: the Host researches and drafts a starting scene; nothing is stored',
  routes: {
    '/api/v1/scenario-builder': {
      GET: {
        actions: {
          capabilities: read('Say whether web search and web fetch are configured for the builder'),
        },
      },
      POST: {
        actions: {
          build: read('Run the builder as a tool loop and stream its events and the drafted scene; calls the LLM provider', { returns: 'sse' }),
        },
      },
    },
  },
});
