/**
 * The `/api/v1/photos` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, destructive, read, write } from '../define';
import { deleteStoredFileQuery } from '../schemas/files';
import { listGalleryQuery, saveSchema } from '../schemas/photos';

export const photos = defineResource({
  name: 'photos',
  summary: 'Stored files as gallery entries: the /photos view, the user\'s saved pictures and every album it can show',
  routes: {
    '/api/v1/photos': {
      GET: {
        default: read('List the user\'s gallery, or one store\'s album with `album`, by query, tags and page', { query: listGalleryQuery }),
        actions: { albums: read('List every album the gallery can show: characters, projects and stores') },
      },
      POST: { default: write('Save a stored file (by link id) to the gallery; refuses one already saved', { input: saveSchema }) },
    },
    '/api/v1/photos/[id]': {
      GET: { default: read('Get one gallery entry with its link summary') },
      DELETE: { default: destructive('Remove a gallery entry through `deleteStoredFile`; refuses one in use (`FILE_HAS_ASSOCIATIONS`) unless `dissociate`', { query: deleteStoredFileQuery }) },
    },
  },
});
