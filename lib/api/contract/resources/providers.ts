/**
 * The `/api/v1/providers` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, read } from '../define';
import { listProvidersQuery } from '../schemas/providers';

export const providers = defineResource({
  name: 'providers',
  summary: 'The LLM and search providers registered by plugins',
  routes: {
    '/api/v1/providers': {
      GET: {
        default: read(
          'List the provider catalogue: each registered LLM and search provider with its capabilities, config needs, options schema, the kinds it serves, whether it runs locally, its legacy names, attachment support and declared models; `capability` keeps only the providers that serve one kind',
          { query: listProvidersQuery },
        ),
      },
    },
  },
});
