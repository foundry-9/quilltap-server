/**
 * An annotation gets the seat that wrote it, where only one can have
 * (`migrations/lib/annotation-seats.ts`, #1017).
 *
 * @module migrations/lib/row-repairs/annotation-seats
 */

import { soleWriterSeats, type AnnotationToSeat } from '../annotation-seats';
import { replaceRow, type RowRepair } from './types';

export const seatAnnotations: RowRepair = {
  id: 'add-annotation-participant-id-v1',
  since: '5.0.3',
  always: 'a note can still be written with no seat on record, and a certain writer is certain in any file',
  what: 'find who wrote the annotations',
  onFile({ conversationAnnotations = [], chats = [] }) {
    if (conversationAnnotations.length === 0) return { changed: 0, skipped: 0 };
    const seats = soleWriterSeats(
      conversationAnnotations as unknown as AnnotationToSeat[],
      new Map(chats.flatMap((chat) => (typeof chat?.id === 'string' ? [[chat.id, chat.participants] as const] : []))),
    );
    let changed = 0;
    conversationAnnotations.forEach((note, index) => {
      const participantId = typeof note?.id === 'string' ? seats.get(note.id) : undefined;
      if (!participantId) return;
      replaceRow(conversationAnnotations, index, { participantId });
      changed += 1;
    });
    return { changed, skipped: 0 };
  },
};
