/**
 * The `/api/v1/calliope` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, destructive, read, write } from '../define';
import {
  createCalliopeChatSchema,
  decisionSchema,
  discardUploadSchema,
  listSchema,
  pictureRouteQuerySchema,
  renameSchema,
  sendMessageSchema,
  setModelSchema,
} from '../schemas/calliope';

export const calliope = defineResource({
  name: 'calliope',
  houseName: 'Calliope',
  summary: 'Calliope\'s conversations: a character-less, memory-free theme assistant about one theme draft, and her proposals',
  routes: {
    '/api/v1/calliope': {
      GET: {
        default: read('List the conversations about a theme draft, most recent first', { query: listSchema }),
        actions: {
          'picture-route': read('Report what a Send would do with an attached picture: whether the model reads it, and which describer would write a description instead; calls no provider', { query: pictureRouteQuerySchema }),
        },
      },
      POST: {
        default: write('Open a conversation about a theme draft', { input: createCalliopeChatSchema }),
        actions: {
          upload: write('Store a reference picture (multipart) under Calliope/ in Quilltap General'),
          'discard-upload': destructive('Remove an upload dropped before sending, while it is still under Calliope/', { input: discardUploadSchema }),
        },
      },
    },
    '/api/v1/calliope/[id]': {
      GET: { default: read('Get one conversation\'s details') },
      POST: {
        actions: {
          keep: write('Keep a proposal: re-judge it against the draft, record the decision and return its operations; 409 when stale', { input: decisionSchema }),
          try: read('Get a proposal\'s result for the live preview: its tokens and scoped custom CSS; records nothing', { input: decisionSchema }),
          discard: write('Discard a proposal', { input: decisionSchema }),
          'stop-turn': write('Stop the reply being written, keeping what streamed; answers how many runs it stopped'),
        },
      },
      PATCH: {
        default: write('Rename the conversation', { input: renameSchema }),
        actions: { 'set-model': write('Switch the conversation\'s connection profile', { input: setModelSchema }) },
      },
      DELETE: { default: destructive('Delete the conversation with its attachments still under Calliope/') },
    },
    '/api/v1/calliope/[id]/messages': {
      GET: { default: read('Load the messages, with each proposal judged against the draft as it now is') },
      POST: { default: write('Send a message and stream Calliope\'s reply; calls the LLM provider. A picture her model cannot read is first described by one describer, the one the composer named; 409 with nothing sent when that route is stale or the describer fails', { returns: 'sse', input: sendMessageSchema }) },
    },
  },
});
