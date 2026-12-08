/**
 * The `/api/v1/images` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, destructive, read, write } from '../define';
import { addTagSchema, listImagesQuery, removeTagSchema } from '../schemas/images';

export const images = defineResource({
  name: 'images',
  houseName: 'The Lantern',
  summary: 'Stored files as images: the image gallery\'s view, with uploads, URL imports, generation and their tags',
  routes: {
    '/api/v1/images': {
      GET: { default: read('List image files with their tags and usage counts, optionally by tag', { query: listImagesQuery }) },
      POST: {
        default: write('Upload an image (multipart) or import one from a URL (JSON)'),
        actions: {
          generate: write('Generate images with a connection profile and store them; calls the image provider, and the LLM provider to screen the prompt when the Concierge asks'),
        },
      },
    },
    '/api/v1/images/[id]': {
      GET: { default: read('Get one image with its usages and the character albums that hold a copy; also answers for an album link id') },
      POST: {
        actions: {
          'add-tag': write('Tag an image with a chat or theme', { input: addTagSchema }),
          'remove-tag': write('Remove a tag from an image', { input: removeTagSchema }),
        },
      },
      DELETE: { default: destructive('Delete an image and its bytes; refuses one in use unless its file is already gone') },
    },
  },
});
