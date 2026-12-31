/**
 * The dates that an import before 5.1 left wrong in a chat
 * (`migrations/lib/chat-dates.ts`).
 *
 * @module migrations/lib/row-repairs/chat-dates
 */

import { ChatDates, type LineToDateBy } from '../chat-dates';
import { replaceRow, type RowRepair } from './types';

export const dateImportedChatSeats: RowRepair = {
  id: 'date-imported-chat-seats-v1',
  since: '5.1.0',
  what: 'date imported chats by their own messages',
  onFile({ chats = [] }) {
    let changed = 0;
    let skipped = 0;
    chats.forEach((chat, index) => {
      if (chat === null || typeof chat !== 'object') return;
      const dates = new ChatDates(chat);
      for (const line of Array.isArray(chat.messages) ? (chat.messages as Array<LineToDateBy | null>) : []) {
        if (line !== null && typeof line === 'object') dates.read(line);
      }
      const { unreadable, ...changes } = dates.changes();
      if (unreadable) skipped += 1;
      if (Object.keys(changes).length === 0) return;
      replaceRow(chats, index, changes);
      changed += 1;
    });
    return { changed, skipped };
  },
};
