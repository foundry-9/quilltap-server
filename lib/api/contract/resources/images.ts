/**
 * The `/api/v1/images` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, destructive, read, write } from '../define';
import { addTagSchema, listImagesQuery, removeTagSchema } from '../schemas/images';
import { deleteStoredFileQuery } from '../schemas/files';

export const images = defineResource({
  name: 'images',
  houseName: 'The Lantern',
  summary: 'Stored files as images: the image gallery\'s view, with uploads, URL imports, generation and their tags',
  routes: {
    '/api/v1/images': {
      GET: { default: read('List stored pictures (links whose meta says IMAGE) with their tags and usage counts, optionally by tag; `id` and `fileId` are the link id. The pickers moved to Library views in 4.18', { query: listImagesQuery, agentOnly: true }) },
      POST: {
        default: write('Upload an image (multipart) or import one from a URL (JSON); answers with its link id', { response: 'ImageCreatedResponse' }),
        actions: {
          generate: write('Generate images with an image profile (`profileId`; a connection profile id is a 400) and store them, answering with their link ids and, as `failed`, how many came back empty or could not be stored (a 502 when none could be); calls the image provider, and the LLM provider to screen the prompt when the Concierge asks'),
        },
      },
    },
    '/api/v1/images/[id]': {
      GET: { default: read('Get one image by its link id (or an old `files.id` through its alias), from its link and meta, with its usages and the character albums that hold a copy; a picture with no meta answers a slim album record') },
      POST: {
        actions: {
          'add-tag': write('Tag an image with a chat or theme', { input: addTagSchema }),
          'remove-tag': write('Remove a tag from an image', { input: removeTagSchema }),
        },
      },
      DELETE: { default: destructive('Delete a picture by its link id (an album picture included) through `deleteStoredFile`; refuses one in use (`FILE_HAS_ASSOCIATIONS`) unless `dissociate`. A row no link holds is deleted after the pointers at it are cleared', { query: deleteStoredFileQuery }) },
    },
  },
});
