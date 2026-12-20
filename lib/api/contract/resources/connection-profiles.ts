/**
 * The `/api/v1/connection-profiles` routes: every verb and the `?action=` names it answers.
 * The shared verbs come from the profile family (`../families/profiles.ts`);
 * the actions below are the connection kind's own.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, read, write } from '../define';
import { profileRoutes } from '../families/profiles';
import {
  addTagSchema,
  autoConfigureSchema,
  removeTagSchema,
  testConnectionSchema,
  testMessageSchema,
} from '../schemas/connection-profiles';

export const connectionProfiles = defineResource({
  name: 'connection-profiles',
  summary: 'Connection profiles: an LLM provider, model, key and settings that chats and characters run on',
  routes: {
    ...profileRoutes('connection', {
      list: { note: 'in sort order' },
      collection: {
        POST: {
          'test-connection': read('Test a provider, key and base URL, stored or unsaved (the provider door\'s chat probe; the app uses `POST /api/v1/models?action=probe`); calls the LLM provider', { input: testConnectionSchema, agentOnly: true }),
          'test-message': read('Send a short test message with a given provider, model and stored key (the provider door\'s chat probe with a model); calls the LLM provider', { input: testMessageSchema, agentOnly: true }),
          reorder: write('Set the sort index of several profiles at once'),
          'reset-sort': write('Reset the sort order: default first, then others, then cheap ones, each alphabetically'),
          'auto-configure': read('Suggest settings for an unsaved profile from catalogs, web search and the default LLM; calls the LLM provider', { input: autoConfigureSchema }),
        },
      },
      item: {
        GET: {
          'get-tags': read('Get the profile\'s tags for the editor'),
          'context-window': read('The context window the profile\'s requests are budgeted against, and where it came from; for an Ollama profile that states none, looks at the server (never loads a model)'),
        },
        POST: {
          'add-tag': write('Tag the profile', { input: addTagSchema }),
          'remove-tag': write('Remove a tag from the profile', { input: removeTagSchema }),
          'auto-configure': write('Fill in the profile\'s settings from catalogs, web search and the default LLM and save them; calls the LLM provider'),
        },
      },
    }),
  },
});
