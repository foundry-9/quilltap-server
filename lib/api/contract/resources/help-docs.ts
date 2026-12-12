/**
 * The `/api/v1/help-docs` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, read } from '../define';
import { searchHelpDocsQuery } from '../schemas/help-docs';

export const helpDocs = defineResource({
  name: 'help-docs',
  summary: 'The bundled help documents the Guide shows and searches',
  routes: {
    '/api/v1/help-docs': {
      GET: {
        default: read('List help documents, metadata only'),
        actions: {
          'chat-count': read('Count the Salon chats (help chats and other types excluded)'),
          search: read('Find help documents whose title or text contains a term, with a snippet; title hits first', { query: searchHelpDocsQuery }),
        },
      },
    },
    '/api/v1/help-docs/[id]': {
      GET: { default: read('Get one help document with its content') },
    },
  },
});
