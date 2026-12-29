/**
 * The `/api/v1/chat-files` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, destructive, read, write } from '../define';
import { deleteStoredFileQuery } from '../schemas/files';
import { tagSchema } from '../schemas/chat-files';

export const chatFiles = defineResource({
  name: 'chat-files',
  summary: 'Stored files seen as chat attachments: tagging one with a character and deleting it',
  routes: {
    '/api/v1/chat-files/[id]': {
      POST: {
        default: read('Answers 400: an action is required'),
        actions: { tag: write("Tag a chat file with a character", { input: tagSchema }) },
      },
      DELETE: { default: destructive('Delete a chat file by its link id through `deleteStoredFile`; the message it is attached to is a use, so it refuses (`FILE_HAS_ASSOCIATIONS`, with `filedForChats`) unless `dissociate`, which also takes it off the message', { query: deleteStoredFileQuery, response: 'ChatFileDeletedResponse' }) },
    },
  },
});
