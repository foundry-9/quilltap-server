/**
 * The `/api/v1/help-chats` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, destructive, read, write } from '../define';
import { createHelpChatSchema, renameSchema, sendMessageSchema, updateContextSchema } from '../schemas/help-chats';

export const helpChats = defineResource({
  name: 'help-chats',
  summary: 'Help chats: conversations with help-enabled characters about the page the user is on',
  routes: {
    '/api/v1/help-chats': {
      GET: {
        default: read('List help chats, most recently updated first'),
        actions: { eligibility: read('List the help-enabled characters and whether a tool-capable connection profile can serve them') },
      },
      POST: { default: write('Create a help chat for a page with the chosen characters', { input: createHelpChatSchema }) },
    },
    '/api/v1/help-chats/[id]': {
      GET: { default: read('Get one help chat with its participants and message count') },
      POST: {
        actions: {
          'stop-turn': write('Stop the reply being written, keeping what streamed; answers how many runs it stopped'),
        },
      },
      PATCH: {
        default: write('Rename a help chat', { input: renameSchema }),
        actions: { 'update-context': write("Change the help chat's page and note the navigation in the chat", { input: updateContextSchema }) },
      },
      DELETE: { default: destructive('Delete a help chat') },
    },
    '/api/v1/help-chats/[id]/messages': {
      GET: { default: read("List a help chat's messages") },
      POST: { default: write('Send a message to a help chat and stream the reply; calls the LLM provider', { input: sendMessageSchema, returns: 'sse' }) },
    },
  },
});
