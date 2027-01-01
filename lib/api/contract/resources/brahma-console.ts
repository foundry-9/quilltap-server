/**
 * The `/api/v1/brahma-console` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, destructive, read, write } from '../define';
import {
  createBrahmaChatSchema,
  discardUploadSchema,
  renameSchema,
  saveOutputSchema,
  sendMessageSchema,
  setContextSchema,
  setModelSchema,
} from '../schemas/brahma-console';

export const brahmaConsole = defineResource({
  name: 'brahma-console',
  houseName: 'Brahma',
  summary: 'The Console: character-less, memory-free model chats, including Writing Assistant conversations',
  routes: {
    '/api/v1/brahma-console': {
      GET: { default: read('List the Console chats, most recent first') },
      POST: {
        default: write('Create a Console chat, or a Writing Assistant conversation with its context', { input: createBrahmaChatSchema }),
        actions: {
          upload: write('Store an attachment (multipart) under Brahma/ in Quilltap General'),
          'discard-upload': destructive('Remove an attachment dropped before sending, while it is still under Brahma/', { input: discardUploadSchema }),
        },
      },
    },
    '/api/v1/brahma-console/[id]': {
      GET: { default: read('Get one chat\'s details: mode and resolved Writing Assistant context') },
      POST: {
        actions: {
          'save-output': write('Save a Writing Assistant output to a document store as Markdown; 409 when a file is there unless overwriting, or (code CHANGED_ELSEWHERE) when it changes while it is overwritten', { input: saveOutputSchema }),
          'stop-turn': write('Stop the reply being written, keeping what streamed; answers how many runs it stopped'),
        },
      },
      PATCH: {
        default: write('Rename the chat', { input: renameSchema }),
        actions: {
          'set-model': write('Switch the chat\'s connection profile', { input: setModelSchema }),
          'set-context': write('Replace a Writing Assistant conversation\'s context', { input: setContextSchema }),
        },
      },
      DELETE: { default: destructive('Delete the chat with its attachments still under Brahma/') },
    },
    '/api/v1/brahma-console/[id]/messages': {
      GET: { default: read('Load the chat\'s messages with their attachments resolved') },
      POST: { default: write('Send a message and stream the reply; calls the LLM provider', { returns: 'sse', input: sendMessageSchema }) },
    },
  },
});
