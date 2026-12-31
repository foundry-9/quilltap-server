/**
 * The dates an import before 5.1 left wrong in a chat (refactor 5.1, S14.P17).
 *
 * - A SillyTavern import dated every seat at the moment of the import, after
 *   all the lines of the file. A seat without history access reads nothing
 *   older than its own date, so nobody could read the conversation.
 * - Any import, of a `.qtap` file too, wrote its own clock into `lastMessageAt`.
 *
 * Two callers: the migration `date-imported-chat-seats-v1`, and the repair that a
 * backup restore and a `.qtap` import run over the chats of their file
 * (`migrations/lib/row-repairs/chat-dates.ts`). Both hand the rule a chat, then
 * its lines one by one, in any order.
 * Pure, and logs nothing: a migration must not load the app's logger.
 *
 * @module migrations/lib/chat-dates
 */

import { isCharacterAuthoredMessage } from '@/lib/chat/chat-activity';
import type { ChatEvent } from '@/lib/schemas/types';

/** What is read of a chat. Nothing has checked it, so any field may be missing or of another type. */
export interface ChatToDate {
  participants?: unknown;
  createdAt?: unknown;
  lastMessageAt?: unknown;
  /** Only whether there is one is asked ({@link hasRecord}), so its first characters are enough. */
  sillyTavernMetadata?: unknown;
}

/** What is read of a line. */
export interface LineToDateBy {
  type?: unknown;
  role?: unknown;
  systemSender?: unknown;
  systemKind?: unknown;
  customAnnouncer?: unknown;
  participantId?: unknown;
  createdAt?: unknown;
}

export interface ChatDateChanges {
  /** All the seats, the earliest with their new date. Absent when none moves. */
  participants?: unknown[];
  /** Absent when the stored one stands. */
  lastMessageAt?: string;
  /** A date or a cast that could not be read, so that half of the chat was not judged. */
  unreadable: boolean;
}

/** A `lastMessageAt` this much later than the last line is not that line's: a reply can be stored a moment after its date. */
const DRIFT_MS = 60 * 60 * 1000;

const ISO_MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:?\d{2})$/;

/** NaN for anything but a whole ISO date with its zone. `Date` reads a number or half a date as some other day. */
const momentOf = (value: unknown): number =>
  (typeof value === 'string' && ISO_MOMENT.test(value) ? Date.parse(value) : Number.NaN);

/**
 * Whether the chat carries the record of a SillyTavern file. An empty one (`{}`)
 * counts: the wizard wrote it for a file that had none, and nothing else writes
 * one. NULL, the JSON word `null` and empty text are no record.
 */
const hasRecord = (metadata: unknown): boolean => metadata != null && metadata !== '' && metadata !== 'null';

type Seat = { id?: unknown; createdAt?: unknown };

/** One chat under judgement: give it every line with `read`, then ask for the `changes`. */
export class ChatDates {
  private readonly seats: Seat[] | null;
  private readonly seatIds: ReadonlySet<unknown>;
  /** When the first of the seats was taken; NaN when any of their dates cannot be read. */
  private readonly firstSeatAt: number;
  private oldestLineAt = Number.POSITIVE_INFINITY;
  private lastLineAt = Number.NEGATIVE_INFINITY;
  private undatedLine = false;
  private isContinuation = false;
  private saidByADepartedSeat = false;

  constructor(private readonly chat: ChatToDate) {
    const { participants } = chat;
    this.seats = Array.isArray(participants) && participants.every((seat) => seat !== null && typeof seat === 'object')
      ? participants as Seat[]
      : null;
    this.seatIds = new Set(this.seats?.map((seat) => seat.id));
    this.firstSeatAt = (this.seats ?? []).reduce((first, seat) => Math.min(first, momentOf(seat.createdAt)), Number.POSITIVE_INFINITY);
  }

  /** Read a line. Only what a character said has a date that counts, as for `lastMessageAt` itself. */
  read(line: LineToDateBy): void {
    if (line.systemSender === 'host' && line.systemKind === 'continuation-from') this.isContinuation = true;
    if (!isCharacterAuthoredMessage(line as ChatEvent)) return;
    const saidAt = momentOf(line.createdAt);
    if (Number.isNaN(saidAt)) {
      this.undatedLine = true;
      return;
    }
    this.oldestLineAt = Math.min(this.oldestLineAt, saidAt);
    this.lastLineAt = Math.max(this.lastLineAt, saidAt);
    if (line.participantId != null && saidAt < this.firstSeatAt && !this.seatIds.has(line.participantId)) {
      this.saidByADepartedSeat = true;
    }
  }

  changes(): ChatDateChanges {
    const changes: ChatDateChanges = {
      unreadable: this.undatedLine || this.seats === null || Number.isNaN(this.firstSeatAt),
    };
    if (this.isAnImportedCast()) {
      const createdAt = new Date(this.oldestLineAt).toISOString();
      changes.participants = this.seats!.map((seat) =>
        (momentOf(seat.createdAt) === this.firstSeatAt ? { ...seat, createdAt } : seat));
    }
    // With a line whose date cannot be read, which line is the last is not known.
    if (!this.undatedLine && Number.isFinite(this.lastLineAt) && momentOf(this.chat.lastMessageAt) - this.lastLineAt > DRIFT_MS) {
      changes.lastMessageAt = new Date(this.lastLineAt).toISOString();
    }
    return changes;
  }

  /**
   * Whether the seats were all dated at an import, by the rule of
   * `lateJoinCutFor` (`lib/chat/context/message-attribution.ts`): no seat was
   * there at the oldest line, and the chat is not a continuation, whose seats
   * are dated on purpose.
   *
   * That rule asks what a seat may read for now; this one rewrites the row, so
   * it also asks for what tells an import from a chat whose first cast is gone.
   * Until 3.3 a removed seat was deleted from its chat, and a character who came
   * later could be left as the earliest. An importer dated the seats before it
   * made the chat, while that character joined after. And a line said before the
   * seats by a seat that is no longer there was said by the first cast.
   *
   * Neither is enough for the oldest chats: their lines name no seat, and a
   * restore or an import could date the chat itself by its own clock. So the
   * chat must carry its SillyTavern record, which only an importer writes. The
   * one-character importer left it out when the file had none; such a chat is
   * not told from a native one, and keeps the exception of `lateJoinCutFor`.
   */
  private isAnImportedCast(): boolean {
    return hasRecord(this.chat.sillyTavernMetadata)
      && !this.isContinuation
      && !this.saidByADepartedSeat
      && Number.isFinite(this.firstSeatAt)
      && this.oldestLineAt < this.firstSeatAt
      && this.firstSeatAt <= momentOf(this.chat.createdAt);
  }
}
