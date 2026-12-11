/**
 * The `/api/v1/connection-profiles` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, destructive, read, write } from '../define';
import {
  addTagSchema,
  autoConfigureSchema,
  listConnectionProfilesQuery,
  removeTagSchema,
  testConnectionSchema,
  testMessageSchema,
} from '../schemas/connection-profiles';

export const connectionProfiles = defineResource({
  name: 'connection-profiles',
  summary: 'Connection profiles: an LLM provider, model, key and settings that chats and characters run on',
  routes: {
    '/api/v1/connection-profiles': {
      GET: { default: read('List connection profiles in sort order with their keys and tags; `imageCapable=true` keeps image-capable ones', { query: listConnectionProfilesQuery }) },
      POST: {
        default: write('Create a connection profile; 409 when the name is taken'),
        actions: {
          'test-connection': read('Test a provider, key and base URL, stored or unsaved (the provider door\'s chat probe; the app uses `POST /api/v1/models?action=probe`); calls the LLM provider', { input: testConnectionSchema, agentOnly: true }),
          'test-message': read('Send a short test message with a given provider, model and stored key (the provider door\'s chat probe with a model); calls the LLM provider', { input: testMessageSchema, agentOnly: true }),
          reorder: write('Set the sort index of several profiles at once'),
          'reset-sort': write('Reset the sort order: default first, then others, then cheap ones, each alphabetically'),
          'auto-configure': read('Suggest settings for an unsaved profile from catalogs, web search and the default LLM; calls the LLM provider', { input: autoConfigureSchema }),
        },
      },
    },
    '/api/v1/connection-profiles/[id]': {
      GET: {
        default: read('Get one connection profile with its key information'),
        actions: { 'get-tags': read('Get the profile\'s tags for the editor') },
      },
      POST: {
        actions: {
          'add-tag': write('Tag the profile', { input: addTagSchema }),
          'remove-tag': write('Remove a tag from the profile', { input: removeTagSchema }),
          'auto-configure': write('Fill in the profile\'s settings from catalogs, web search and the default LLM and save them; calls the LLM provider'),
        },
      },
      PUT: { default: write('Update a connection profile; any subset of fields, `null` clears one') },
      DELETE: { default: destructive('Delete a connection profile') },
    },
  },
});
