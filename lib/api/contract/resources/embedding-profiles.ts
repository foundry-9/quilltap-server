/**
 * The `/api/v1/embedding-profiles` routes: every verb and the `?action=` names it answers.
 * The shared verbs come from the profile family (`../families/profiles.ts`);
 * the actions below are the embedding kind's own.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, destructive, read, write } from '../define';
import { profileRoutes } from '../families/profiles';
import { fetchEmbeddingModelsQuery, listEmbeddingModelsQuery, reindexBodySchema } from '../schemas/embedding-profiles';

export const embeddingProfiles = defineResource({
  name: 'embedding-profiles',
  summary: 'Embedding profiles: the provider and model that turn memories, documents and help into vectors',
  routes: {
    ...profileRoutes('embedding', {
      list: { note: 'a Built-in profile adds its vocabulary stats, and each profile its embedding status counts' },
      updateNote: 'queues re-embedding when the default\'s output changes',
      collection: {
        GET: {
          'list-models': write('List the plugins\' declared embedding models, for one provider or all, and cache them (the provider door\'s built-in embedding list)', { query: listEmbeddingModelsQuery, agentOnly: true }),
          'fetch-models': read('Fetch the models a provider has installed, Ollama and the like (the provider door\'s live embedding list); calls the embedding provider', { query: fetchEmbeddingModelsQuery, agentOnly: true }),
          'list-providers': read('List the names of the providers that support embeddings (the provider catalogue, filtered)', { agentOnly: true }),
        },
        POST: {
          test: read('Embed one short text with an unsaved profile\'s settings (the provider door\'s embedding probe); calls the embedding provider', { agentOnly: true }),
        },
      },
      item: {
        POST: {
          refit: write('Queue a vocabulary refit and re-embedding for a built-in (TF-IDF) profile'),
          reindex: write('Queue re-embedding of everything, or only rows whose stored dimension differs; the jobs call the embedding provider', { input: reindexBodySchema }),
          reapply: destructive('Queue slicing and renormalising stored vectors to the profile\'s truncated dimension; backs up each database first'),
        },
      },
    }),
  },
});
