/**
 * Chat Transcript Operations
 *
 * Puts a whole old transcript into a chat that has just been made: the
 * repository half of the replay door (`lib/chat/lines/replay-transcript.ts`,
 * which is what a restore and an import call).
 *
 * `addMessage` is for somebody who has just spoken. It counts the chat, dates
 * it to now, takes the speaker's turn and announces a change, for every row.
 * An old transcript is none of that: here the rows go in by batches, and the
 * chat's own row is written once, from the rows that are in.
 */

import { ChatEventSchema, type ChatEvent, type ChatMetadata } from '@/lib/schemas/types';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { logger } from '@/lib/logger';
import { publishRealtime } from '@/lib/realtime/bus';
import { MESSAGES_PER_TURN, yieldToEventLoop } from '@/lib/utils/sleep';
import { isConstraintError, isUniqueConstraintError } from '../sqlite-errors';
import type { ChatOpsContext } from './chats-ops-context';
import { unitOfWork } from '../unit-of-work';
import { requireMainDb } from './main-db';
import { safeWrite } from './safe-query';
import { withStrictRepositoryFailures } from './strict-failures';

/**
 * How many rows of an old transcript go in with one transaction, between two
 * turns of the event loop. Each insert runs the full-text triggers, so the time
 * goes by the length of the text: 500 replies of 5,000 characters held the
 * server for well over 100 ms.
 */
export const ROWS_PER_TRANSCRIPT_BATCH = 200;

/** Whose turn it was when the chat was archived, in the ids its seats have here. */
export type TranscriptRotation = Partial<
  Pick<ChatMetadata, 'turnQueue' | 'spokenThisCycleParticipantIds' | 'cycleOrderParticipantIds'>
>;

export interface TranscriptInsertOptions {
  /**
   * `archive`: the chat was last active when its last line was said, and last
   * changed at `updatedAt` (now, when the archive does not say). `now`: both
   * are this moment. Whichever it is, a change made to the chat while the rows
   * went in is later, and its date stands.
   */
  dates: { kind: 'archive'; updatedAt?: string } | { kind: 'now' };
  /** The archived turn order; null leaves the chat with none, so the next selection draws one. */
  rotation: TranscriptRotation | null;
  /**
   * The transcript version of the chat this one takes the place of, under the
   * same id, where it is known. The chat goes on from it, or from the clock if
   * that is higher ({@link ChatTranscriptOps.settleChatRow}): an open window
   * drops an answer whose version is lower than the one it holds.
   */
  versionFloor?: number;
}

export interface RefusedTranscriptRow {
  /** The row's id, or an empty string when it has none. */
  id: string;
  reason: 'invalid' | 'duplicate-id' | 'constraint';
  detail: string;
}

/** What became of the rows. */
export interface TranscriptInsertReport {
  /** The ids of the rows that are in, in the order they went. */
  landed: string[];
  /** How many of those are messages; the rest are system events. */
  messages: number;
  /** Rows at fault, each left out alone. */
  refused: RefusedTranscriptRow[];
}

/**
 * The transcript, or the chat's row after it, could not be written.
 *
 * `lines`: some rows are missing; the batches named in `report` are in.
 * `chat-row`: every row that could go in is in, but the chat's dates and its
 * message count could not be brought up to date.
 *
 * Whichever it was, `chatGone` says that the chat was deleted meanwhile:
 * nothing is left of it, and nothing more may be written for it.
 */
export class TranscriptInsertError extends Error {
  constructor(
    readonly stage: 'lines' | 'chat-row',
    readonly report: TranscriptInsertReport,
    cause: unknown,
  ) {
    super(getErrorMessage(cause), { cause });
    this.name = 'TranscriptInsertError';
  }

  get chatGone(): boolean {
    return this.cause instanceof ChatGone;
  }
}

interface EncodedRow {
  id: string;
  isMessage: boolean;
  sql: string;
  params: unknown[];
}

/** The chat was deleted while its lines were going in. */
class ChatGone extends Error {
  constructor() {
    super('it was deleted while its messages were being put in');
    this.name = 'ChatGone';
  }
}

/**
 * The transcript version of every chat whose lines ever changed: what a
 * replace restore hands on to the chats it brings back under their old ids.
 *
 * Synchronous on purpose. The wipe calls it as its last act before the tables
 * are emptied, with no wait between the two: a line posted in such a gap would
 * raise a version above the one that was read.
 *
 * @throws when they cannot be read
 */
export function readTranscriptVersions(): Map<string, number> {
  const rows = requireMainDb('Transcript versions')
    .prepare('SELECT "id", "transcriptVersion" AS version FROM "chats" WHERE "transcriptVersion" > 0')
    .all() as Array<{ id: string; version: number }>;
  logger.debug('Transcript versions read', { chats: rows.length });
  return new Map(rows.map((row) => [row.id, row.version]));
}

/** How often this connection has changed a row: it moves with every write of this process. */
function writesSoFar(): number {
  return (requireMainDb('Transcript insert').prepare('SELECT total_changes() AS n').get() as { n: number }).n;
}

/** How often the chat's facts are read when each time another write gets in between. */
const FACT_READS = 5;

export class ChatTranscriptOps {
  constructor(
    private readonly ctx: ChatOpsContext,
    /** The two facts of the chat's row that are read from its lines. */
    private readonly read: {
      visibleMessages: (chatId: string) => Promise<number>;
      lastPlayedAt: (chatId: string) => Promise<string | null>;
    },
  ) {}

  /**
   * Insert `rows` into a chat that has none yet.
   *
   * The turn order is written first, before the server can do anything else,
   * so a turn taken while a long transcript goes in is not undone at its end.
   * Every row is validated and encoded before the first is stored. Then they
   * go in, {@link ROWS_PER_TRANSCRIPT_BATCH} to a transaction. Last, the chat's
   * row gets its count, its dates and its version, once, and the change is
   * announced once.
   *
   * The event loop gets a turn between batches, so the chat can be read,
   * written to or deleted meanwhile: the count and the date come from the rows
   * and the version only rises. Inside a caller's own transaction nothing
   * yields, because another request's writes would join it.
   *
   * @throws {TranscriptInsertError} with what had landed. Batches that landed
   *   stay, and the chat's row speaks for them, unless a caller's transaction
   *   is open, which the caller then rolls back.
   */
  async insertTranscript(
    chatId: string,
    rows: readonly ChatEvent[],
    options: TranscriptInsertOptions,
  ): Promise<TranscriptInsertReport> {
    return safeWrite(async () => {
      const inTransaction = requireMainDb('Transcript insert').inTransaction;
      const report: TranscriptInsertReport = { landed: [], messages: 0, refused: [] };
      const updatedAtBefore = this.readUpdatedAt(chatId);

      let failure: unknown;
      try {
        this.writeRotation(chatId, options.rotation);
        const encoded = await this.encodeRows(chatId, rows, report, inTransaction);
        await this.insertBatches(chatId, encoded, report, inTransaction);
      } catch (error) {
        failure = error;
      }
      if (failure !== undefined && (inTransaction || failure instanceof ChatGone)) {
        throw new TranscriptInsertError('lines', report, failure);
      }

      let rowFailure: unknown;
      try {
        await this.settleChatRow(chatId, options, updatedAtBefore);
      } catch (error) {
        rowFailure = error;
      }
      logger.debug('Old transcript inserted into a chat', {
        chatId,
        rows: rows.length,
        landed: report.landed.length,
        messages: report.messages,
        refused: report.refused.length,
        dates: options.dates.kind,
        versionFloor: options.versionFloor ?? 0,
        inTransaction,
        failed: failure !== undefined,
      });
      // The chat's deletion says more than whatever failed before it.
      if (rowFailure instanceof ChatGone) {
        throw new TranscriptInsertError(failure === undefined ? 'chat-row' : 'lines', report, rowFailure);
      }
      if (failure !== undefined) {
        if (rowFailure !== undefined) {
          logger.error('The chat row could not be brought up to date after a transcript that was cut short', {
            chatId,
            error: getErrorMessage(rowFailure),
          });
        }
        throw new TranscriptInsertError('lines', report, failure);
      }
      if (rowFailure !== undefined) throw new TranscriptInsertError('chat-row', report, rowFailure);
      return report;
    }, 'Failed to insert a transcript', { chatId, rows: rows.length });
  }

  /** As the row was created: any other value at the end was written by somebody else meanwhile. */
  private readUpdatedAt(chatId: string): string | null {
    const row = requireMainDb('Transcript insert')
      .prepare('SELECT "updatedAt" FROM "chats" WHERE "id" = ?')
      .get(chatId) as { updatedAt: string | null } | undefined;
    return row?.updatedAt ?? null;
  }

  private writeRotation(chatId: string, rotation: TranscriptRotation | null): void {
    const fields = Object.entries(rotation ?? {}).filter(([, value]) => typeof value === 'string');
    if (fields.length === 0) return;
    requireMainDb('Transcript insert')
      .prepare(`UPDATE "chats" SET ${fields.map(([field]) => `"${field}" = ?`).join(', ')} WHERE "id" = ?`)
      .run(...fields.map(([, value]) => value), chatId);
  }

  /** The rows as statements to run. One that the schema refuses goes into `report` instead. */
  private async encodeRows(
    chatId: string,
    rows: readonly ChatEvent[],
    report: TranscriptInsertReport,
    inTransaction: boolean,
  ): Promise<EncodedRow[]> {
    const messagesCollection = await this.ctx.getMessagesCollection();
    const encoded: EncodedRow[] = [];
    for (const [index, row] of rows.entries()) {
      if (!inTransaction && index > 0 && index % MESSAGES_PER_TURN === 0) await yieldToEventLoop();
      const parsed = ChatEventSchema.safeParse(row);
      if (!parsed.success) {
        const id = (row as { id?: unknown } | null | undefined)?.id;
        report.refused.push({ id: typeof id === 'string' ? id : '', reason: 'invalid', detail: parsed.error.message });
        continue;
      }
      encoded.push({
        id: parsed.data.id,
        isMessage: parsed.data.type === 'message',
        ...messagesCollection.encodeInsert({ ...parsed.data, chatId }),
      });
    }
    return encoded;
  }

  private async insertBatches(
    chatId: string,
    encoded: readonly EncodedRow[],
    report: TranscriptInsertReport,
    inTransaction: boolean,
  ): Promise<void> {
    const size = inTransaction ? Math.max(encoded.length, 1) : ROWS_PER_TRANSCRIPT_BATCH;
    for (let start = 0; start < encoded.length; start += size) {
      if (start > 0) await yieldToEventLoop();
      const batch = encoded.slice(start, start + size);
      // Told to the report only once the transaction has landed.
      const refused: RefusedTranscriptRow[] = [];
      const landed = unitOfWork('main', 'Transcript insert', ({ db }) => {
        // `chat_messages` has no foreign key: without this a chat deleted
        // between two batches would be left the rest of its lines.
        if (!db.prepare('SELECT 1 FROM "chats" WHERE "id" = ?').get(chatId)) throw new ChatGone();
        return batch.filter((row) => {
          try {
            db.prepare(row.sql).run(...row.params);
            return true;
          } catch (error) {
            // SQLite undoes the refused statement alone; the transaction goes on.
            if (!isConstraintError(error)) throw error;
            const reason = isUniqueConstraintError(error) ? 'duplicate-id' : 'constraint';
            refused.push({ id: row.id, reason, detail: toError(error).message });
            return false;
          }
        });
      });
      for (const row of landed) {
        report.landed.push(row.id);
        if (row.isMessage) report.messages++;
      }
      report.refused.push(...refused);
    }
  }

  /**
   * Bring the chat's row up to date with its lines, in one write, and announce
   * the change.
   *
   * "Could not read" is neither "no lines" nor "nobody spoke": what cannot be
   * read is left as the chat was created with, the rest is written, and then
   * this throws. The version rises in any case, because lines are in.
   *
   * The version is never below the clock in milliseconds. The chat may have
   * been here before under this id and been deleted, and then nothing in the
   * instance says how far it had counted, but a window still open on it knows.
   * A count of writes cannot outrun the clock, which also puts a second return
   * of the same chat above the first.
   *
   * `updatedAt` is the archive's only when nobody has changed it since
   * `updatedAtBefore` was read: a line posted meanwhile keeps its later date.
   */
  private async settleChatRow(
    chatId: string,
    options: TranscriptInsertOptions,
    updatedAtBefore: string | null,
  ): Promise<void> {
    const now = this.ctx.getCurrentTimestamp();
    // The reads wait and the write below does not. A line that another request
    // stored and counted meanwhile must not be lost from the count or the date,
    // so after any write they are read again.
    let before = writesSoFar();
    let facts = await this.readChatFacts(chatId, options, now);
    for (let read = 1; read < FACT_READS && writesSoFar() !== before; read++) {
      logger.debug('The database changed while a replayed chat was counted; counting again', { chatId, read });
      before = writesSoFar();
      facts = await this.readChatFacts(chatId, options, now);
    }
    const { unread } = facts;
    const set: Record<string, string | number | null> = facts.set;
    const updatedAt = options.dates.kind === 'archive' ? options.dates.updatedAt ?? now : now;

    const fields = Object.keys(set);
    // Above the floor, the clock and what this row has reached by itself: a
    // line posted while the old ones went in has raised it already.
    const { changes } = requireMainDb('Transcript insert')
      .prepare(
        `UPDATE "chats"
            SET ${fields.map((field) => `"${field}" = ?, `).join('')}
                "updatedAt" = CASE WHEN "updatedAt" IS ? THEN ? ELSE MAX(COALESCE("updatedAt", ''), ?) END,
                "transcriptVersion" = MAX(COALESCE("transcriptVersion", 0), ?, ?) + 1
          WHERE "id" = ?`,
      )
      .run(...Object.values(set), updatedAtBefore, updatedAt, updatedAt, options.versionFloor ?? 0, Date.now(), chatId);
    if (changes === 0) throw new ChatGone();
    // The bus delivers it a moment later, after a caller's transaction has ended.
    publishRealtime('chats', chatId);
    if (unread !== undefined) throw unread;
  }

  /** The count and the last date, from the lines. One that cannot be read is left out, and `unread` says why. */
  private async readChatFacts(
    chatId: string,
    options: TranscriptInsertOptions,
    now: string,
  ): Promise<{ set: { messageCount?: number; lastMessageAt?: string | null }; unread: unknown }> {
    const set: { messageCount?: number; lastMessageAt?: string | null } = {};
    let unread: unknown;
    try {
      set.messageCount = await withStrictRepositoryFailures(() => this.read.visibleMessages(chatId));
    } catch (error) {
      unread = error;
    }
    try {
      const lastPlayedAt = await withStrictRepositoryFailures(() => this.read.lastPlayedAt(chatId));
      set.lastMessageAt = lastPlayedAt !== null && options.dates.kind === 'now' ? now : lastPlayedAt;
    } catch (error) {
      unread ??= error;
    }
    return { set, unread };
  }
}
