/**
 * The `/api/v1/ui` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, read } from '../define';
import { globalSearchQuery } from '../schemas/ui';

export const ui = defineResource({
  name: 'ui',
  summary: 'Endpoints that serve the interface itself: global search',
  routes: {
    '/api/v1/ui/search': {
      GET: { default: read('Search chats, characters, documents, tags, messages and memories, grouped by type', { query: globalSearchQuery }) },
    },
  },
});
