/**
 * The Librarian's note of a save in Document Mode, which quotes what changed in the file.
 *
 * @module services/librarian-notifications/save-note
 */

import type { MessageEvent } from '@/lib/schemas/types';

/** The `systemKind` of the note. */
export const SAVE_NOTE_KIND = 'saved';

/** Whether a line is the note of a person's save, as opposed to one of a character's change (`edited-by-character`). */
export function isSaveNote(message: Pick<MessageEvent, 'systemSender' | 'systemKind'>): boolean {
  return message.systemSender === 'librarian' && message.systemKind === SAVE_NOTE_KIND;
}
