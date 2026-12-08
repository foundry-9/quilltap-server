/**
 * The `/api/v1/providers` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, read } from '../define';

export const providers = defineResource({
  name: 'providers',
  summary: 'The LLM and search providers registered by plugins',
  routes: {
    '/api/v1/providers': {
      GET: { default: read('List registered LLM and search providers with capabilities, config needs and options schemas') },
    },
  },
});
