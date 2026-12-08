/**
 * The `/api/v1/models` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, destructive, read, write } from '../define';
import { listModelsQuery, modelActionSchema, providerTargetSchema } from '../schemas/models';

export const models = defineResource({
  name: 'models',
  summary: 'LLM models: the cached model lists and, for providers that manage their own models, the provider\'s server',
  routes: {
    '/api/v1/models': {
      GET: { default: read('List cached models, optionally for one provider', { query: listModelsQuery }) },
      POST: {
        default: write('Fetch a provider\'s model list and cache it; calls the LLM provider', { input: providerTargetSchema }),
        actions: {
          'server-state': read('Get the models a provider\'s own server holds and what each is doing; calls the LLM provider', { input: providerTargetSchema }),
          load: write('Load a model into the provider server\'s memory; calls the LLM provider', { input: modelActionSchema }),
          unload: write('Unload a model, or pause its download; calls the LLM provider', { input: modelActionSchema }),
          download: write('Ask the provider\'s server to download a model; calls the LLM provider', { input: modelActionSchema }),
          remove: destructive('Delete a model from the provider server\'s cache; calls the LLM provider', { input: modelActionSchema }),
        },
      },
    },
  },
});
