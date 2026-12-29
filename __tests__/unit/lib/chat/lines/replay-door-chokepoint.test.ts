/**
 * An old transcript goes into a chat through one door, `replayTranscript`
 * (`lib/chat/lines/replay-transcript.ts`; refactor 5.1, S7.P11 and S7.P12).
 * `addMessage` is for somebody who has just spoken: for every line it counts
 * the chat, writes its row, takes a turn and announces a change, and it does
 * not notice that the chat was deleted meanwhile.
 */

import { defineFence } from '../../../../helpers/fence'

defineFence({
  name: 'replayed transcripts',
  door: 'replayTranscript or replayWhatLands (lib/chat/lines/replay-transcript.ts) to put old lines into a chat',
  roots: ['lib/import', 'lib/backup', 'lib/chat/apply-chat-continuation.ts'],
  sees: [
    'lib/backup/restore/restore.ts',
    'lib/chat/apply-chat-continuation.ts',
    'lib/import/quilltap-import/import-entities.ts',
    'lib/import/sillytavern-import-service.ts',
  ],
  // Any mention, so that the method cannot be taken off its repository either.
  find: /\baddMessage\b/,
  catches: [
    'await repos.chats.addMessage(id, row)',
    'const { addMessage } = repos.chats',
    "await repos.chats['addMessage'](id, row)",
  ],
  passes: ['// was `chats.addMessage(id, row)`', 'await replayTranscript(repos.chats, id, rows, options)'],
})
