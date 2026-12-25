/**
 * What counts as a message among the rows a backup or a `.qtap` bundle carries
 * for a chat. The rows are the chat's whole transcript: its messages, and its
 * `system` events (what a background task such as scene tracking spent), which
 * travel with it but are never counted as messages.
 *
 * Pure.
 *
 * @module backup/chat-rows
 */

/** Whether a transcript row is a message. */
export function isMessageRow(row: { type?: unknown }): boolean {
  return row.type === 'message';
}

/** How many of a chat's transcript rows are messages. */
export function countChatMessages(rows: ReadonlyArray<{ type?: unknown }>): number {
  return rows.filter(isMessageRow).length;
}
