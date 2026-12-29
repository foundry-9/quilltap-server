/**
 * Which seat wrote a conversation annotation that names only its writer.
 *
 * Before 5.0.3 a note recorded no seat, only the name it was signed with. A
 * name does not settle who wrote it: two seats can share one, and a renamed
 * character's old notes keep the old name, with no record of the rename. So the
 * name is not used here. A note is given a seat only when a single character
 * had been seated in the chat by the time it was written; every other note
 * keeps none, and goes by the name rule (`isSignedBySeat`) as before (#1017).
 *
 * Two callers: the migration `add-annotation-participant-id-v1`, and the repair a
 * backup restore and a `.qtap` import run over the rows of their file
 * (`migrations/lib/row-repairs/annotation-seats.ts`).
 * Pure, and logs nothing: a migration must not load the app's logger.
 *
 * @module migrations/lib/annotation-seats
 */

/** What is read of a note. An archive's rows are not checked yet, so any field may be missing. */
export interface AnnotationToSeat {
  id: string;
  chatId: string;
  messageIndex: number;
  characterName: string;
  participantId?: string | null;
  createdAt: string;
}

/** What is read of a chat's participant. Removed ones stay in the list. */
export interface AnnotatedSeat {
  id: string;
  characterId?: string | null;
  createdAt?: string | null;
}

/** What a call with no seat signs as. */
const UNSEATED_NAME = 'Unknown';

const timeOf = (value: unknown): number => (typeof value === 'string' ? Date.parse(value) : NaN);

/** The seat of the one character in the chat when the note was written, or null. */
function soleSeatAt(seats: unknown, writtenAt: number): string | null {
  if (!Array.isArray(seats) || Number.isNaN(writtenAt)) return null;
  // A seat with no usable time may have been there.
  const present = (seats as Array<AnnotatedSeat | null>)
    .filter((seat) => !(timeOf(seat?.createdAt) > writtenAt));
  const [first] = present;
  if (!first?.id || !first.characterId) return null;
  return present.every((seat) => seat?.characterId === first.characterId) ? first.id : null;
}

/**
 * Note id → the seat that wrote it, for the notes with none on record where
 * that is certain. A seat has one note on a message, so a message that would
 * give it two gives it neither.
 */
export function soleWriterSeats(
  notes: ReadonlyArray<AnnotationToSeat>,
  seatsByChatId: ReadonlyMap<string, unknown>,
): Map<string, string> {
  const claims = new Map<string, string[]>();
  const found = new Map<string, string>();
  const claim = (note: AnnotationToSeat, seatId: string) => {
    const key = JSON.stringify([note.chatId, note.messageIndex, seatId]);
    claims.set(key, [...(claims.get(key) ?? []), note.id]);
  };
  for (const note of notes) {
    if (!note) continue;
    if (note.participantId) {
      claim(note, note.participantId);
      continue;
    }
    if (note.characterName === UNSEATED_NAME) continue;
    const seatId = soleSeatAt(seatsByChatId.get(note.chatId), timeOf(note.createdAt));
    if (!seatId) continue;
    claim(note, seatId);
    found.set(note.id, seatId);
  }
  for (const noteIds of claims.values()) {
    if (noteIds.length > 1) for (const id of noteIds) found.delete(id);
  }
  return found;
}
