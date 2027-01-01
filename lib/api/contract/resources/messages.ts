/**
 * The `/api/v1/messages` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, destructive, read, write } from '../define';
import {
  deleteMessageQuery,
  editMessageSchema,
  messagesChatQuery,
  reattributeActionSchema,
  swipeActionSchema,
  swipeQuery,
  transcriptQuery,
} from '../schemas/messages';

export const messages = defineResource({
  name: 'messages',
  summary: 'Salon chat messages: listing, sending, editing, swiping, re-attributing and deleting them',
  routes: {
    '/api/v1/messages': {
      GET: {
        default: read("List a chat's stored message events, unprojected", { query: messagesChatQuery }),
        actions: {
          transcript: read("Read a chat's projected transcript, or only an unchanged flag when knownVersion still matches", { query: transcriptQuery }),
        },
      },
      POST: {
        default: write('Send or continue a message in a chat and stream the reply; calls the LLM provider', {
          query: messagesChatQuery,
          returns: 'sse',
        }),
      },
    },
    '/api/v1/messages/[id]': {
      GET: {
        default: read('Get one message'),
        actions: {
          'edit-impact': read('Report what editing the message would disturb: later model calls that read it and memories it formed'),
        },
      },
      POST: {
        actions: {
          swipe: write('Generate an alternative reply, streamed with stream=1, or switch to the swipe at swipeIndex; asks first, as DELETE does, when the turn has memories; calls the LLM provider', {
            input: swipeActionSchema,
            query: swipeQuery,
            returns: 'sse',
          }),
          reattribute: destructive('Re-attribute the message to another participant and retire the memories it formed', {
            input: reattributeActionSchema,
          }),
        },
      },
      PUT: {
        default: write("Edit a message's content, optionally regenerating the memories it formed", { input: editMessageSchema }),
      },
      DELETE: {
        default: destructive('Delete a message or its swipe group, asking first when memories came from it', {
          query: deleteMessageQuery,
          response: 'MessageDeleteResponse',
        }),
      },
    },
  },
});
