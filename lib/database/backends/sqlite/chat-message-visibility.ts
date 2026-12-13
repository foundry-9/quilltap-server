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

/**
 * The swipe rule beside the visibility levels (#584): true for a row outside
 * any swipe group, and for the one variant of each group the Salon shows.
 *
 * A regenerate stores another variant in the line's swipe group and keeps the
 * others. The standing variant is the newest: the highest `swipeIndex`, and on
 * a tie the later stored row (`createdAt`, then `id`), the same judgement as
 * `liveSwipeVariantIds` (`lib/chat/swipe-variants.ts`) — change one and you
 * must change the other. The search index holds every variant, so a reader
 * that wants a transcript as the Salon shows it adds this to its `WHERE`.
 *
 * @param alias table alias the outer query gives `chat_messages` (required:
 *   the rule is a correlated subquery that compares against it).
 */
export function chatMessageLiveSwipeSql(alias: string): string {
  if (!alias) throw new Error('chatMessageLiveSwipeSql needs the outer table alias');
  const p = `${alias}.`;
  const idx = (q: string) => `COALESCE(${q}"swipeIndex", 0)`;
  return (
    `(${p}"swipeGroupId" IS NULL OR NOT EXISTS (SELECT 1 FROM "chat_messages" sw` +
    ` WHERE sw."chatId" = ${p}"chatId" AND sw."swipeGroupId" = ${p}"swipeGroupId" AND sw."id" <> ${p}"id"` +
    ` AND (${idx('sw.')} > ${idx(p)} OR (${idx('sw.')} = ${idx(p)}` +
    ` AND (sw."createdAt" > ${p}"createdAt" OR (sw."createdAt" = ${p}"createdAt" AND sw."id" > ${p}"id"))))))`
  );
}
