/**
 * The `/api/v1/mount-points` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, destructive, read, write } from '../define';
import { deleteStoredFileQuery } from '../schemas/files';
import {
  copyFileSchema,
  createFolderSchema,
  createMountPointSchema,
  deconvertSchema,
  deleteFileSchema,
  deleteFolderSchema,
  descriptionBodySchema,
  filePathSchema,
  leftoverSchema,
  listBlobsQuery,
  moveFileSchema,
  moveFolderSchema,
  patchBodySchema,
  readBlobQuery,
  readFileQuery,
  scopedWorkSchema,
  searchFilesQuery,
  semanticSearchSchema,
  settleStrayFilesSchema,
  syncSchema,
  updateMountPointSchema,
} from '../schemas/mount-points';

export const mountPoints = defineResource({
  name: 'mount-points',
  houseName: 'The Scriptorium',
  summary: 'Document stores: folders on disk or in the database, with their files, folders, blobs and search index',
  routes: {
    '/api/v1/mount-points': {
      GET: {
        default: read('List every document store with its embedded chunk count, marking the Uploads store, the stores that may be deconverted (`mayDeconvert`), the built-in stores that are in a folder (`strandedInFolder`), the built-in stores (`builtIn`), which cannot be frozen, and the vaults of archived characters (`ownerArchived`), which take nothing new'),
        actions: {
          'stray-files': read('Count the files lying loose in the files directory, in no store, as copies of stored bytes (duplicates) or bytes held nowhere else (unique); thumbnails, archive bundles, migration archives and the directory of a project that names no store are not counted; all zeros with `waitingForStartupFiling: true` until the start-up filing has finished'),
          'search-files': read('Find documents by file name or path (the composer\'s # menu)', { query: searchFilesQuery }),
        },
      },
      POST: {
        default: write('Create a document store', { input: createMountPointSchema }),
        actions: {
          'semantic-search': read('Search document chunks by meaning; calls the embedding provider', { input: semanticSearchSchema }),
          'settle-stray-files': destructive('Remove the loose files that copy stored bytes, and file the unique ones into the Uploads store under `recovered/` (`mode: file`) or delete them (`mode: discard`); 409 until the start-up filing has finished', { input: settleStrayFilesSchema }),
        },
      },
    },
    '/api/v1/mount-points/[id]': {
      GET: {
        default: read('Get one store with its embedded chunk count, its capability flags, `mayDeconvert`, `strandedInFolder`, `builtIn` and `ownerArchived`'),
        actions: {
          leftovers: read('List the hidden files that cut-off saves left in a folder-backed store: the unfinished new text (`unfinished-save`) and the text from before the save (`earlier-text`); files of a save that is running are not listed, and a folder that cannot be read is a 409'),
        },
      },
      POST: {
        actions: {
          scan: write('Scan the store for new and changed files and queue their embedding'),
          convert: write('Move a folder-backed store\'s documents into the database'),
          deconvert: write('Move a database store\'s documents out to a server-local folder', { input: deconvertSchema }),
          sync: destructive('Mirror a database store to a server-local directory; can propagate deletes either way', { input: syncSchema }),
          'move-file': write('Move a file to a path in this or another store', { input: moveFileSchema }),
          'copy-file': write('Copy a file into this or another store; `force` replaces a file already there', { input: copyFileSchema }),
          'link-file': write('Hard-link a file into this or another store', { input: moveFileSchema }),
          'unlink-file': write('Take a file out of its hard-link group; it keeps its content', { input: filePathSchema }),
          'write-file': write('Write a file from a multipart upload; `force` replaces a file already there'),
          'delete-file': destructive('Delete a file, through `deleteStoredFile` for an indexed one; refuses one in use (`FILE_HAS_ASSOCIATIONS`) unless `dissociate`', { input: deleteFileSchema }),
          'delete-folder': destructive('Delete a folder; `recursive` deletes everything inside it too, refused with `FILE_HAS_ASSOCIATIONS` when a file is in use unless `dissociate`', { input: deleteFolderSchema }),
          'move-folder': write('Move a folder within this store or into another', { input: moveFolderSchema }),
          'copy-folder': write('Copy a folder within this store or into another', { input: moveFolderSchema }),
          'remove-leftover': destructive('Delete for good one file that a cut-off save left, as `?action=leftovers` listed it; refused when it has changed since or belongs to a running save', { input: leftoverSchema }),
          'keep-leftover': write('Turn one file that a cut-off save left into a visible file of the store, under its document\'s name or beside the document; replaces nothing', { input: leftoverSchema }),
          reindex: write('Re-extract and re-chunk the store\'s files, optionally under one path; `force` redoes files already current', { input: scopedWorkSchema }),
          embed: write('Queue embedding jobs for the store\'s files, optionally under one path; the jobs call the embedding provider', { input: scopedWorkSchema }),
        },
      },
      PATCH: { default: write('Update a store\'s name, base path, type, patterns or `enabled` flag (off means that the store is frozen)', { input: updateMountPointSchema }) },
      DELETE: { default: destructive('Delete a store and its indexed data') },
    },
    '/api/v1/mount-points/[id]/blobs': {
      GET: { default: read('List the store\'s blob metadata, optionally in one folder', { query: listBlobsQuery }) },
      POST: { default: write('Upload a file (multipart) through the store\'s ingest; replaces a file at the same path') },
    },
    '/api/v1/mount-points/[id]/blobs/[...path]': {
      GET: { default: read('Serve the bytes of the blob or text document at a path', { returns: 'bytes', query: readBlobQuery }) },
      PATCH: { default: write('Set the description of the blob, or the SVG kept as a document, at a path', { input: descriptionBodySchema }) },
      DELETE: { default: destructive('Delete the blob or text document at a path, through `deleteStoredFile` for an indexed file; refuses one in use (`FILE_HAS_ASSOCIATIONS`) unless `dissociate`', { query: deleteStoredFileQuery }) },
    },
    '/api/v1/mount-points/[id]/files': {
      GET: { default: read('List the store\'s files and folders for the file browser') },
    },
    '/api/v1/mount-points/[id]/files/[...path]': {
      GET: {
        default: read('Read a file as UTF-8 or base64 in a JSON envelope, with an optional line window (`notUtf8` marks text of a file that is not valid UTF-8); `raw=1` answers its bytes', { query: readFileQuery }),
        actions: {
          links: read('List every place the file\'s content appears and which are hard-linked to it'),
          'render-html': read('Render a .docx file as HTML for the read-only viewer'),
        },
      },
      PUT: { default: write('Write a file from JSON or multipart; a file already there needs `force`', { response: 'MountFileWrittenResponse' }) },
      PATCH: { default: write('Rename a file, set its description, or both', { input: patchBodySchema }) },
      DELETE: { default: destructive('Delete the file at a path, through `deleteStoredFile` for an indexed file; refuses one in use (`FILE_HAS_ASSOCIATIONS`) unless `dissociate`', { query: deleteStoredFileQuery }) },
    },
    '/api/v1/mount-points/[id]/folders': {
      POST: { default: write('Create a folder in a store', { input: createFolderSchema, response: 'MountFolderCreatedResponse' }) },
    },
  },
});
