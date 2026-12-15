/**
 * The `/api/v1/files` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, destructive, read, write } from '../define';
import { deleteFileQuery, downloadFileQuery, findBySha256Query, listFilesQuery, relinkFromBackupBody, thumbnailQuery } from '../schemas/files';

export const files = defineResource({
  name: 'files',
  summary: 'Stored files by link id: uploads, project files, archive bundles and their bytes by id',
  routes: {
    '/api/v1/files': {
      GET: { default: read('List stored files (every link with meta, in any store) and archive bundles (from their `bundle.json` sidecars), newest first, filtered by category, project (its own store), folder (in its store; `/archives/` for a bundle) or `filter=general` (no project\'s store); `id` and `fileId` are the link id (an archive bundle answers its id, `characters.archiveFileId`). `category=ARCHIVE` lists only the bundles; `category=BACKUP` is accepted and lists nothing (backups are downloads and `data/backups/`, never stored files)', { query: listFilesQuery }),
        actions: {
          'find-by-sha256': read('Where content with this SHA-256 is already stored: every live link to those bytes, in any store, oldest first, with its store, path, size and whether Quilltap filed it (has meta); an empty list when nothing holds it. Hash a file before uploading it to learn whether it is already here. Reads only', {
            query: findBySha256Query,
            response: 'StoredContentMatchesResponse',
          }),
        },
      },
      POST: {
        actions: {
          upload: write('Upload a file (multipart) to a project or the Uploads store; a same-named file filed in the same place is replaced; answers with the stored file\'s link id', {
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
        default: read('Serve a stored file\'s bytes by its link id (or, through its alias, a `files.id` from before 4.17), or an archive bundle\'s encrypted bytes by its id; `download=1` makes it an attachment', { returns: 'bytes', query: downloadFileQuery }),
        actions: { thumbnail: read('Serve a WebP thumbnail of an image file by its link id (or, through its alias, a `files.id` from before 4.17), generating and caching it under that id when needed', { returns: 'bytes', query: thumbnailQuery }) },
      },
      DELETE: {
        default: destructive('Delete a stored file by its link id (or, through its alias, a `files.id` from before 4.17) through `deleteStoredFile`: the link goes, its meta and aliases with it, and the bytes when no other link holds them; refuses a file in use (`FILE_HAS_ASSOCIATIONS`) unless `dissociate` (or `force`) is set. An archive bundle\'s id deletes the bundle and its sidecar, refused while an archived character holds it (`ARCHIVE_BUNDLE_HELD`) unless `force` is set', {
          query: deleteFileQuery,
          response: 'FileDeletedResponse',
        }),
      },
    },
  },
});
