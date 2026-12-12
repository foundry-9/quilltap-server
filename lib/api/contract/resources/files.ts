/**
 * The `/api/v1/files` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, destructive, read, write } from '../define';
import { deleteFileQuery, downloadFileQuery, listFilesQuery, relinkFromBackupBody, thumbnailQuery } from '../schemas/files';

export const files = defineResource({
  name: 'files',
  summary: 'Stored files as file rows: the Files page\'s view of uploads, project files and their bytes by id or storage key',
  routes: {
    '/api/v1/files': {
      GET: { default: read('List file rows, newest first, filtered by project, folder, category or `filter=general`; each entry\'s `id` is its link id, `fileId` its row id', { query: listFilesQuery }) },
      POST: {
        actions: {
          upload: write('Upload a file (multipart) to a project or the Uploads store; a same-named file in the folder is overwritten; answers with the stored file\'s link id', {
            response: 'FileUploadedResponse',
          }),
          'relink-from-backup': write('Point stored references that name a deleted file row back at a document-store link holding the same content, matched through the row\'s content hash in an older main-database backup; `dryRun` (default true) plans only', {
            input: relinkFromBackupBody,
            response: 'RelinkFromBackupResponse',
          }),
        },
      },
    },
    '/api/v1/files/[id]': {
      GET: {
        default: read('Serve a stored file\'s bytes by its link id (or a `files.id` from before 4.17); `download=1` makes it an attachment', { returns: 'bytes', query: downloadFileQuery }),
        actions: { thumbnail: read('Serve a WebP thumbnail of an image file by its link id or `files.id`, generating and caching it under that id when needed', { returns: 'bytes', query: thumbnailQuery }) },
      },
      DELETE: {
        default: destructive('Delete a stored file by its link id (or the `files.id` of a row describing it) through `deleteStoredFile`: the link goes, the bytes when no other link holds them, and the rows describing it; refuses a file in use (`FILE_HAS_ASSOCIATIONS`) unless `dissociate` (or `force`) is set. A row no link holds (an archive bundle) is deleted on its own', {
          query: deleteFileQuery,
          response: 'FileDeletedResponse',
        }),
      },
    },
    '/api/v1/files/proxy/[...key]': {
      GET: { default: read('Serve a file\'s bytes by its storage key; `download=1` makes it an attachment', { returns: 'bytes', query: downloadFileQuery }) },
    },
  },
});
