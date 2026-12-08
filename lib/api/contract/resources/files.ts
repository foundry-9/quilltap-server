/**
 * The `/api/v1/files` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, destructive, read, write } from '../define';
import { deleteFileQuery, downloadFileQuery, listFilesQuery, thumbnailQuery } from '../schemas/files';

export const files = defineResource({
  name: 'files',
  summary: 'Stored files as file rows: the Files page\'s view of uploads, project files and their bytes by id or storage key',
  routes: {
    '/api/v1/files': {
      GET: { default: read('List file rows, newest first, filtered by project, folder, category or `filter=general`', { query: listFilesQuery }) },
      POST: { actions: { upload: write('Upload a file (multipart) to a project or the Uploads store; a same-named file in the folder is overwritten') } },
    },
    '/api/v1/files/[id]': {
      GET: {
        default: read('Serve a file\'s bytes; `download=1` makes it an attachment', { returns: 'bytes', query: downloadFileQuery }),
        actions: { thumbnail: read('Serve a WebP thumbnail of an image file, generating and caching it when needed', { returns: 'bytes', query: thumbnailQuery }) },
      },
      DELETE: { default: destructive('Delete a file and its bytes; refuses a linked file unless `force` or `dissociate` is set', { query: deleteFileQuery }) },
    },
    '/api/v1/files/proxy/[...key]': {
      GET: { default: read('Serve a file\'s bytes by its storage key; `download=1` makes it an attachment', { returns: 'bytes', query: downloadFileQuery }) },
    },
  },
});
