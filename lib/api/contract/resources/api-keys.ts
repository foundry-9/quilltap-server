/**
 * The `/api/v1/api-keys` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, destructive, read, write } from '../define';

export const apiKeys = defineResource({
  name: 'api-keys',
  houseName: 'Saquel Ytzama',
  summary: 'Provider API keys, stored encrypted and shown masked',
  routes: {
    '/api/v1/api-keys': {
      GET: { default: read('List API keys, masked', { response: 'ApiKeyListResponse' }) },
      POST: {
        default: write('Store a new API key for a provider'),
        actions: {
          'auto-associate': write('Attach API keys to connection, image and embedding profiles that lack a valid one'),
          export: read('Export every API key as a JSON file sealed with a passphrase'),
          import: write('Import API keys from a sealed export file, skipping, replacing or renaming duplicates'),
          'import-preview': read('Open a sealed export file and list its keys and which are duplicates'),
        },
      },
    },
    '/api/v1/api-keys/[id]': {
      GET: { default: read('Get one API key, masked') },
      POST: { actions: { test: read('Test an API key against its provider and record its last use when valid; calls the provider') } },
      PUT: { default: write('Update an API key\'s label, active flag or key value') },
      DELETE: { default: destructive('Delete an API key') },
    },
  },
});
