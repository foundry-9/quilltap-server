/**
 * The `/api/v1/tags` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, destructive, read, write } from '../define';
import { createTagSchema, listTagsQuery, updateTagSchema } from '../schemas/tags';

export const tags = defineResource({
  name: 'tags',
  summary: 'Tags on characters, chats, connection, image and embedding profiles, and files',
  routes: {
    '/api/v1/tags': {
      GET: { default: read('List tags with usage counts, optionally filtered by a name search', { query: listTagsQuery }) },
      POST: { default: write('Create a tag; answers 200 with the existing tag when the name is taken', { input: createTagSchema }) },
    },
    '/api/v1/tags/[id]': {
      GET: { default: read('Get one tag with usage counts') },
      PUT: { default: write('Rename a tag or change its quick-hide flag and visual style', { input: updateTagSchema }) },
      DELETE: { default: destructive('Delete a tag and remove it from everything it marks; answers the stores whose files carry it still, each with the reason (frozen, converting or unwritable)', { response: 'DeletedFromFilesResponse' }) },
    },
  },
});
