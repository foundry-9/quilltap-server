/**
 * No `context-summary` rows (refactor 4.17, data-model leftovers §5.2,
 * Phase 4). The summary fold used to write a `type: 'context-summary'` row
 * to `chat_messages` beside `chats.contextSummary`; nothing read it, and
 * `delete-context-summary-rows-v1` removed the stored ones. The type name now
 * appears once, in the retired-type set behind `isRetiredChatEventType`
 * (`lib/schemas/chat.types.ts`), which import and restore use to skip such a
 * row in an old file. A quoted `'context-summary'` anywhere else under
 * `lib/`, `server/` or `web/src/` is a writer, a reader or a second copy of
 * the predicate coming back.
 *
 * Production sources only: tests may still build such a row to prove it is
 * skipped or ignored.
 */

import { isRetiredChatEventType } from '@/lib/schemas/chat.types'

import { defineFence } from '../../../helpers/fence'

defineFence({
  name: 'the retired context-summary row type',
  door: 'isRetiredChatEventType (lib/schemas/chat.types.ts)',
  roots: ['lib', 'server', 'web/src'],
  extensions: ['.ts', '.tsx', '.js', '.mjs'],
  sees: ['lib/schemas/chat.types.ts', 'server/main.ts', 'web/src/app/app.ts'],
  find: /['"]context-summary['"]/,
  allowed: {
    'lib/schemas/chat.types.ts': { reason: 'the one list of retired types', matches: 1 },
  },
  catches: ["await addMessage({ type: 'context-summary', context })", 'if (row.type === "context-summary") skip()'],
  passes: [
    "import { x } from '@/lib/chat/context-summary'",
    "task('update-context-summary')",
    'isRetiredChatEventType(row.type)',
  ],
})

it('the predicate knows the retired type, and no live one', () => {
  expect(isRetiredChatEventType('context-summary')).toBe(true)
  expect(isRetiredChatEventType('message')).toBe(false)
})
