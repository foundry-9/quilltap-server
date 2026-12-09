/**
 * Which `chat_messages` rows a reader sees, as a SQL fragment.
 *
 * One rule with three levels, so the full-text index, the server's message
 * search and the CLI's `chats show` / `chats grep` read the same rows:
 *
 * - `'conversation'`: what a character actually said. `type='message'` rows
 *   with `role IN ('USER','ASSISTANT')`, non-null `content`, and no
 *   `systemSender` or `customAnnouncer`. This is the search index's
 *   eligibility (`chatMessageFtsEligibilitySql` in `./chat-message-fts` is this
 *   level), and the same judgement as `isCharacterAuthoredMessage`
 *   (`lib/chat/chat-activity.ts`) — change one and you must change the other.
 *   Staff rows carry role `ASSISTANT`, so a role test alone let them in (#121).
 * - `'staff'`: the conversation plus the Staff's lines (`systemSender`) and
 *   announcement bubbles (`customAnnouncer`): `type='message'` rows with
 *   content, spoken as USER or ASSISTANT or sent by a Staff member or an
 *   announcer.
 * - `'all'`: every row, `TOOL` and `SYSTEM` rows and the `type='system'`
 *   bookkeeping events (memory extraction, scene tracking, title generation)
 *   included.
 *
 * Pure string work with no imports, so the CLI's core bundle carries it
 * (`lib/cli-core/index.ts`). The text of the `'conversation'` level is what
 * the index triggers are written with; changing it changes the stored trigger
 * SQL, which `ensureChatMessageFtsSchema` then replaces at the next boot.
 *
 * @module lib/database/backends/sqlite/chat-message-visibility
 */

/** The three levels, narrowest first. */
export const CHAT_MESSAGE_VISIBILITY_LEVELS = ['conversation', 'staff', 'all'] as const;

export type ChatMessageVisibilityLevel = (typeof CHAT_MESSAGE_VISIBILITY_LEVELS)[number];

/**
 * The rows `level` shows, as a SQL fragment for a `WHERE` clause.
 *
 * @param alias table alias to qualify the columns with (`'m'` → `m."type"`),
 *   or `''` for an unqualified reference.
 * @param level which rows: `'conversation'` (the default), `'staff'` or `'all'`.
 */
export function chatMessageVisibilitySql(
  alias = '',
  level: ChatMessageVisibilityLevel = 'conversation',
): string {
  const p = alias ? `${alias}.` : '';
  switch (level) {
    case 'conversation':
      return (
        `${p}"type" = 'message' AND ${p}"role" IN ('USER','ASSISTANT') AND ${p}"content" IS NOT NULL` +
        ` AND ${p}"systemSender" IS NULL AND ${p}"customAnnouncer" IS NULL`
      );
    case 'staff':
      return (
        `${p}"type" = 'message' AND ${p}"content" IS NOT NULL` +
        ` AND (${p}"role" IN ('USER','ASSISTANT') OR ${p}"systemSender" IS NOT NULL OR ${p}"customAnnouncer" IS NOT NULL)`
      );
    case 'all':
      return '1 = 1';
    default:
      throw new Error(`Unknown chat message visibility level: ${String(level)}`);
  }
}
