/**
 * Chat Messages Operations
 *
 * Handles message CRUD for chats: get, add, update, delete and
 * count. The stored row is `ChatMessageRowSchema`
 * (`@/lib/schemas/chat-message-row.types`).
 */

import {
  ChatMetadata,
  ChatEvent,
  ChatEventSchema,
} from '@/lib/schemas/types';
import { QueryFilter, SortSpec } from '../interfaces';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import type { ChatOpsContext } from './chats-ops-context';
import { rawQuery } from '../manager';
import { sqlInList } from '../backends/sqlite/in-list';
import { safeQuery, safeWrite } from './safe-query';
import { requireMainDb } from './main-db';
import { selectSoundRows } from './select-columns';
import type { RowOf } from '../table';
import { chatMessages } from '../tables/chats';
import type { EveryRow } from './every-row';
import { keepSound, namedColumns, parseStored } from './stored-row';
import { withStrictRepositoryFailures } from './strict-failures';
import { unitOfWork } from '../unit-of-work';
import { moveCursorsOffDoomedMessages, noteTurnsJoinedByDeletion } from './memory-extraction-cursors.repository';
import {
  computeSpokenThisCycleAfterMessage,
  computeCycleOrderAfterMessage,
  computeTurnQueueAfterMessage,
} from '@/lib/chat/turn-manager';
import {
  isCharacterAuthoredMessage,
  CHARACTER_AUTHORED_MESSAGE_FILTER,
  VISIBLE_MESSAGE_FILTER,
} from '@/lib/chat/chat-activity';
import { publishRealtime } from '@/lib/realtime/bus';
import { withClosedFileMark } from '@/lib/process/closed-file-text';
import { forEachRow } from '@/lib/utils/for-each-row';

/** A message whose `attachments` name a stored file ({@link ChatMessagesOps.findAttachmentUses}). */
export interface AttachmentUse {
  fileId: string;
  chatId: string;
  messageId: string;
}

/**
 * The message up to which a pass over the messages came. Its rowid alone is no
 * mark: SQLite gives the last one out again once its message is deleted, and may
 * number them all afresh in a VACUUM. Together with the id it can be told whether
 * it still holds.
 */
export interface MessageMark {
  rowid: number;
  id: string;
}

/** The messages stored after the first, up to and with the second. */
interface MessageSlice {
  after: number;
  to: MessageMark;
}

/** Few enough that a pass over their `attachments` holds the server for some milliseconds only. */
const MESSAGES_PER_SLICE = 2_000;

/**
 * The messages stored after `mark` in slices, those added while the slices are
 * read included. When the mark no longer holds, which is asked before each
 * slice, what is stored since cannot be told, and the pass begins again.
 */
async function* slicesOfMessages(mark: MessageMark | null): AsyncGenerator<MessageSlice> {
  for (let last = mark; ;) {
    if (last) {
      const [there] = await rawQuery<Array<{ id: string }>>('SELECT "id" FROM "chat_messages" WHERE rowid = ?', [last.rowid]);
      if (there?.id !== last.id) {
        logger.debug('The last message that was read is gone or has another number; reading the messages from the first', { rowid: last.rowid });
        last = null;
      }
    }
    const after = last?.rowid ?? 0;
    const [to] = await rawQuery<MessageMark[]>(
      `SELECT rowid AS "rowid", "id" FROM "chat_messages"
        WHERE rowid = (SELECT MAX("at") FROM (SELECT rowid AS "at" FROM "chat_messages" WHERE rowid > ? ORDER BY rowid LIMIT ?))`,
      [after, MESSAGES_PER_SLICE],
    );
    if (!to) return;
    yield { after, to };
    last = to;
  }
}

/** What the messages of some chats carry ({@link ChatMessagesOps.findAttachmentIdsInChats}). */
export interface AttachmentsOfChats {
  /** Every file the readable lists name, once, in transcript order. */
  ids: string[];
  /** The messages whose list is damaged. What they carry is in no part of `ids`. */
  unreadable: string[];
}

/** What `isLeftOutOfRoomText` needs to know of a message ({@link ChatMessagesOps.findRoomTextMarks}). */
export interface RoomTextMarks {
  id: string;
  targetParticipantIds: string[] | null;
  drewOnClosedFile: boolean | null;
}

/** Stands for the targets of a message whose list cannot be read ({@link ChatMessagesOps.findRoomTextMarks}). */
const UNREADABLE_TARGET = 'unreadable';

export class ChatMessagesOps {
  constructor(private readonly ctx: ChatOpsContext) {}

  /**
   * How many of a chat's rows are bubbles in the transcript: what the chat's
   * `messageCount` stores (`countsAsVisibleMessage`, `@/lib/chat/chat-activity`).
   * A COUNT; no line is read or decoded.
   *
   * @throws when the lines cannot be counted. "Could not count" is never zero.
   */
  async countVisibleMessages(chatId: string): Promise<number> {
    return safeQuery(async () => {
      const messagesCollection = await this.ctx.getMessagesCollection();
      const count = await messagesCollection.countDocuments(
        { chatId, ...(VISIBLE_MESSAGE_FILTER as object) } as QueryFilter,
      );
      logger.debug('Visible messages counted', { chatId, count });
      return count;
    }, 'Failed to count the visible messages of a chat', { chatId });
  }

  /**
   * Work that follows a write of lines, and is no part of its answer. The lines
   * are written by the time this runs, so a failure here must not report them as
   * failed, which would have the caller write them a second time. It is logged
   * as an error, and `otherwise` is the answer.
   */
  private async afterLinesWritten<T>(chatId: string, failed: string, otherwise: T, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      logger.error(failed, { chatId, error: getErrorMessage(error) });
      return otherwise;
    }
  }

  /**
   * One stored counter for the chat row, read again after its lines changed.
   * When it cannot be read it is left out of the update, never stored as "none",
   * and keeps the value it had; the next line written or deleted puts it right.
   *
   * @param read Must throw when it cannot read.
   */
  private async counterUpdate<K extends 'messageCount' | 'lastMessageAt'>(
    chatId: string,
    counter: K,
    read: () => Promise<ChatMetadata[K]>,
  ): Promise<Partial<ChatMetadata>> {
    return this.afterLinesWritten<Partial<ChatMetadata>>(
      chatId, `A stored chat counter (${counter}) could not be brought up to date and was left as it was`, {},
      async () => ({ [counter]: await read() }));
  }

  /**
   * Announce that this chat's transcript changed.
   *
   * The single announcement point, and two halves that must never drift apart:
   * an atomic bump of the chat's `transcriptVersion` — the counter an open
   * Salon tab hands back so the server can answer "unchanged" without
   * serializing the conversation — and the `{topic:'chats', id}` hint that
   * tells it to ask. Publishing without bumping would be answered "unchanged"
   * and the change would never reach the display.
   *
   * **The bump is a raw `$inc`, and the column is deliberately absent from
   * `ChatMetadataSchema`.** Both halves of that matter. A value read and then
   * written could be one another message had already raised: two messages
   * landing together would leave the counter where a tab that read in between
   * already thinks it is, and the second message would never appear. And the
   * counter is this instance's own: in the schema it would travel in exports
   * and backups, and any `update` could name it. Zod strips what it does not
   * declare, so none can. The one other writer, `insertTranscript`
   * (`chats-transcript.ops.ts`), only raises it too: past the version of the
   * chat that a replayed one takes the place of.
   * Read it back with `ChatsRepository.getTranscriptVersion`.
   *
   * `publishRealtime` is a no-op in the forked job child by construction
   * (`lib/realtime/bus.ts`), and a child's buffered `chats.*` writes are
   * replayed by the parent, which is what runs this method — so the hint fires
   * exactly once per change in both worlds, with no double-publish to reason
   * about. (The child's committed write batch announces the same topic from
   * `topicsForWriteBatch`; hints are idempotent and the bus coalesces them.)
   *
   * Public because the funnel is not quite the whole story: the
   * search-and-replace path (`ChatSearchOps.replaceInMessages`) rewrites
   * message rows directly, and a transcript change is a transcript change.
   *
   * @param chatId The chat whose transcript changed.
   */
  async announceTranscriptChange(chatId: string): Promise<void> {
    await safeQuery(async () => {
      const collection = await this.ctx.getCollection();
      await collection.updateOne(
        { id: chatId } as QueryFilter,
        { $inc: { transcriptVersion: 1 } } as never,
      );
      return true;
    }, 'Failed to bump transcript version', { chatId }, false);

    logger.debug('Transcript change announced', { chatId });
    publishRealtime('chats', chatId);
  }

  /**
   * Commit a transcript change: write the chat-row bookkeeping this message
   * write computed, then announce the change.
   *
   * The counter is bumped separately and atomically by
   * {@link announceTranscriptChange}, never folded into `updateData` — see
   * there for why that separation is the point rather than an inefficiency.
   *
   * @param chatId The chat whose transcript changed.
   * @param chat The chat row as already loaded by the caller, or null when it
   *   no longer exists or the write changes nothing on it — in which case
   *   there is no bookkeeping to write, but the change is still announced.
   * @param updateData Any other chat-row bookkeeping this write computed
   *   (message count, cycle state, `lastMessageAt`).
   */
  private async commitTranscriptChange(
    chatId: string,
    chat: ChatMetadata | null,
    updateData: Record<string, unknown> = {},
  ): Promise<void> {
    if (chat && Object.keys(updateData).length > 0) {
      await this.ctx.update(chatId, updateData as Partial<ChatMetadata>);
    }
    await this.announceTranscriptChange(chatId);
  }

  /**
   * Get all messages for a chat
   */
  async getMessages(chatId: string): Promise<ChatEvent[]> {
    return safeQuery(async () => {
      // Rows as stored, before validation: a corrupted one may lack anything.
      const messagesCollection = await this.ctx.getMessagesCollection();
      const rawMessages: ReadonlyArray<{ id?: unknown; type?: unknown } | null | undefined> =
        await messagesCollection.find(
          { chatId } as QueryFilter,
          { sort: { createdAt: 1 } as SortSpec }
        );

      // Validate each message individually - skip corrupted messages rather than
      // failing the entire chat load
      const validMessages: ChatEvent[] = [];
      for (const msg of rawMessages) {
        const result = ChatEventSchema.safeParse(msg);
        if (result.success) {
          validMessages.push(result.data);
        } else {
          logger.warn('Skipping corrupted chat message', {
            chatId,
            messageId: msg?.id || 'unknown',
            messageType: msg?.type || 'unknown',
            errors: result.error.issues.map(i => `${i.path.join('.')}: ${i.message}`),
          });
        }
      }

      return validMessages;
    }, 'Failed to get messages for chat', { chatId }, []);
  }

  /**
   * The transcript as {@link getMessages} orders it, with the rows that had to
   * be left out. A read that fails throws.
   */
  async readEveryEvent(chatId: string): Promise<EveryRow<ChatEvent>> {
    return safeQuery(async () => {
      const messagesCollection = await this.ctx.getMessagesCollection();
      const stored = await messagesCollection.find({ chatId } as QueryFilter, { sort: { createdAt: 1 } as SortSpec });
      const every = keepSound('chat_messages', stored, (row) => ChatEventSchema.parse(row));
      logger.debug('Read every event of a chat', { chatId, rows: every.rows.length, skipped: every.skipped.length });
      return every;
    }, 'Failed to read every event of a chat', { collection: 'chat_messages', chatId });
  }

  /**
   * One message of a chat, or null when it is not there.
   *
   * @throws when it cannot be read, or its row does not validate: "not there"
   *   is only ever said of a message that is not there
   */
  async findMessage(chatId: string, messageId: string): Promise<ChatEvent | null> {
    return safeQuery(async () => {
      const messagesCollection = await this.ctx.getMessagesCollection();
      const row = await messagesCollection.findOne({ id: messageId, chatId } as QueryFilter);
      logger.debug('Chat message read', { chatId, messageId, found: row !== null });
      return row ? parseStored('chat_messages', row, (stored) => ChatEventSchema.parse(stored)) : null;
    }, 'Failed to read a chat message', { chatId, messageId });
  }

  /**
   * What says whether some of a chat's messages are left out of the room's text,
   * read without loading or decoding any message text: one row per listed message
   * that carries a `targetParticipantIds` value or the mark of a line that drew on a
   * file closed to embedding. Whether a row is left out is the caller's to decide
   * with `isLeftOutOfRoomText` (an empty array of targets is the room); this only
   * spares it the transcript. A listed message absent from the result is an ordinary
   * line. One whose columns cannot be read counts as a whisper to nobody who can be
   * named. The chunk embedder asks it once per chunk (#698).
   */
  async findRoomTextMarks(chatId: string, messageIds: readonly string[]): Promise<RoomTextMarks[]> {
    if (messageIds.length === 0) return [];
    return safeQuery(async () => {
      await this.ctx.getMessagesCollection();
      const unreadable: RoomTextMarks[] = [];
      const { rows } = selectSoundRows<RowOf<typeof chatMessages>, 'id' | 'targetParticipantIds' | 'drewOnClosedFile'>(
        chatMessages,
        requireMainDb('Room text marks'),
        ['id', 'targetParticipantIds', 'drewOnClosedFile'],
        { chatId, id: { $in: messageIds }, $or: [{ targetParticipantIds: { $ne: null } }, { drewOnClosedFile: true }] },
        {
          // Fail closed: a target that names nobody reads as a whisper, so the
          // caller keeps the row out of anything the room is shown. (The
          // transcript read rejects such a row too, so no render includes it.)
          onSkipped: ({ id }) => {
            if (id !== null) unreadable.push({ id, targetParticipantIds: [UNREADABLE_TARGET], drewOnClosedFile: null });
          },
        },
      );
      logger.debug('Room text marks read', { chatId, asked: messageIds.length, marked: rows.length, unreadable: unreadable.length });
      return [
        ...rows.map((row) => ({
          id: row.id,
          targetParticipantIds: row.targetParticipantIds ?? null,
          drewOnClosedFile: row.drewOnClosedFile ?? null,
        })),
        ...unreadable,
      ];
    }, 'Failed to read which messages are left out of the room\'s text', { chatId, asked: messageIds.length });
  }

  /**
   * Resolve which chat a message belongs to via a direct indexed lookup on the
   * message id — without loading, scanning, or validating any other chat. Used
   * by the per-message API endpoints so locating a message is O(1) instead of
   * loading and Zod-validating every message in every chat in the account.
   */
  async findChatIdForMessage(messageId: string): Promise<string | null> {
    return safeQuery(async () => {
      const messagesCollection = await this.ctx.getMessagesCollection();
      const row = await messagesCollection.findOne({ id: messageId } as QueryFilter);
      return row ? ((row as { chatId?: string }).chatId ?? null) : null;
    }, 'Failed to resolve chat for message', { messageId }, null);
  }

  /**
   * Add a message to a chat
   */
  async addMessage(chatId: string, message: ChatEvent): Promise<ChatEvent> {
    return safeWrite(async () => {
      // A line written after a file closed to embedding was read carries that from its first write.
      const validated = ChatEventSchema.parse(withClosedFileMark(message));
      const now = this.ctx.getCurrentTimestamp();

      const messagesCollection = await this.ctx.getMessagesCollection();
      await messagesCollection.insertOne({ ...validated, chatId });

      // Update chat metadata. `lastMessageAt` moves only when a *character*
      // posted — see `isCharacterAuthoredMessage`. A Staff announcement is a
      // message row but not conversational activity, and must not resurrect a
      // quiet chat at the top of the list.
      //
      // Only a message row moves any of it. A system event changes neither the
      // visible count nor whose turn it is, so the chat is not read and its
      // lines are not counted for one: a restore or an import adds events one
      // at a time (#989).
      const isActualMessage = validated.type === 'message';
      const chat = isActualMessage ? await this.ctx.findById(chatId) : null;
      const updateData: Record<string, unknown> = {};
      if (chat) {
        Object.assign(updateData, await this.counterUpdate(chatId, 'messageCount', () => this.countVisibleMessages(chatId)));
        if (isCharacterAuthoredMessage(validated)) {
          updateData.lastMessageAt = now;
        }
        updateData.updatedAt = now;
        const cycleUpdate = computeSpokenThisCycleAfterMessage(
          validated,
          chat.participants,
          chat.spokenThisCycleParticipantIds,
        );
        if (cycleUpdate !== null) {
          updateData.spokenThisCycleParticipantIds = cycleUpdate;
        }
        // Strike this speaker from the cycle's drawn rotation. Pure bookkeeping:
        // drawing the next rotation needs talkativeness and happens lazily at
        // the following selection (`resolveCycleOrder`), for which an emptied
        // list is the signal.
        const orderUpdate = computeCycleOrderAfterMessage(
          validated,
          chat.cycleOrderParticipantIds,
        );
        if (orderUpdate !== null) {
          updateData.cycleOrderParticipantIds = orderUpdate;
        }
        const queueUpdate = computeTurnQueueAfterMessage(validated, chat.turnQueue);
        if (queueUpdate !== null) {
          updateData.turnQueue = queueUpdate;
          logger.debug('A queued seat has spoken and leaves the turn queue', { chatId, turnQueue: queueUpdate });
        }
      }
      await this.commitTranscriptChange(chatId, chat, updateData);
      return validated;
    }, 'Failed to add message to chat', { chatId });
  }

  /**
   * Update a specific message in a chat. Null when the chat has no such message.
   *
   * @throws when it could not be saved, or when the message with its changes
   *   does not fit the schema (an `InvalidRowError`); nothing is then written.
   *   Once it is saved, an announcement that fails is logged and not thrown.
   */
  async updateMessage(chatId: string, messageId: string, updates: Partial<ChatEvent>): Promise<ChatEvent | null> {
    return safeWrite(async () => {
      const messagesCollection = await this.ctx.getMessagesCollection();
      const existingMessage = await messagesCollection.findOne({ id: messageId, chatId } as QueryFilter);
      if (!existingMessage) {
        return null;
      }

      const updatedMessage = { ...existingMessage, ...updates };
      const validated = parseStored('chat_messages', updatedMessage, (stored) => ChatEventSchema.parse(stored));

      const columns = namedColumns(validated, updates);
      logger.debug('Writing the named columns of a message', { chatId, messageId, columns: Object.keys(columns) });
      if (Object.keys(columns).length > 0) {
        await messagesCollection.updateOne({ id: messageId } as QueryFilter, { $set: columns });
      }
      // An edited row is a transcript change: swipes, regenerate, a typo fix
      // and a danger reclassification all land here, and an open tab must be
      // told to look again.
      await this.afterLinesWritten(chatId, 'A message was updated, but the change could not be announced', undefined,
        () => this.announceTranscriptChange(chatId));
      logger.debug('Chat message updated', { chatId, messageId, fields: Object.keys(updates) });
      return validated;
    }, 'Failed to update message in chat', { chatId, messageId });
  }

  /**
   * How many message rows a chat holds (every event type). A COUNT on the
   * indexed `chatId` column — no row is read or decoded.
   *
   * @throws when they cannot be counted: that is not zero
   */
  async getMessageCount(chatId: string): Promise<number> {
    return safeQuery(async () => {
      const messagesCollection = await this.ctx.getMessagesCollection();
      const count = await messagesCollection.countDocuments({ chatId } as QueryFilter);
      logger.debug('Chat message count', { chatId, count });
      return count;
    }, 'Failed to get message count for chat', { chatId });
  }

  /**
   * {@link getMessageCount} for many chats in one grouped query — the chat
   * list's batch. Chats with no rows are absent from the map (read them as 0).
   *
   * @throws when they cannot be counted
   */
  async countByChatIds(chatIds: readonly string[]): Promise<Map<string, number>> {
    if (chatIds.length === 0) return new Map();
    return safeQuery(async () => {
      const list = sqlInList(chatIds);
      const rows = await rawQuery<Array<{ chatId: string; total: number | bigint }>>(
        `SELECT "chatId" AS chatId, COUNT(*) AS total
           FROM "chat_messages"
          WHERE "chatId" IN ${list.sql}
          GROUP BY "chatId"`,
        list.params,
      );
      logger.debug('Chat message counts', { chats: chatIds.length, withMessages: rows.length });
      return new Map(rows.map((r) => [r.chatId, Number(r.total)]));
    }, 'Failed to count messages for chats', { chatCount: chatIds.length });
  }

  /**
   * How many different files each chat's messages name in their `attachments`,
   * in one grouped query that reads no message text. A chat whose messages
   * name none is absent from the map (read it as 0). A list that is damaged
   * adds nothing to its chat's number. This is a number to show: a caller that
   * keeps or deletes files asks {@link findAttachmentUses}.
   *
   * @throws when the messages cannot be read: that is not "no files"
   */
  async countAttachmentsByChatIds(chatIds: readonly string[]): Promise<Map<string, number>> {
    if (chatIds.length === 0) return new Map();
    return safeQuery(async () => {
      const list = sqlInList(chatIds);
      // The CASE keeps `json_type` and `json_each` off text that is not JSON.
      const rows = await rawQuery<Array<{ chatId: string; total: number | bigint }>>(
        `SELECT m."chatId" AS chatId, COUNT(DISTINCT named.value) AS total
           FROM "chat_messages" AS m
          CROSS JOIN json_each(
            CASE WHEN NOT json_valid(m."attachments") THEN '[]'
                 WHEN json_type(m."attachments") <> 'array' THEN '[]'
                 ELSE m."attachments" END
          ) AS named
          WHERE m."chatId" IN ${list.sql}
            AND m."type" = 'message'
            AND m."attachments" IS NOT NULL
            AND m."attachments" NOT IN ('', '[]', 'null')
            AND named.type = 'text'
          GROUP BY m."chatId"`,
        list.params,
      );
      logger.debug('Chat attachment counts', { chats: chatIds.length, withAttachments: rows.length });
      return new Map(rows.map((r) => [r.chatId, Number(r.total)]));
    }, 'Failed to count the attachments of chats', { chatCount: chatIds.length });
  }

  /**
   * Every file id the messages of these chats name in their `attachments`, each
   * once, in transcript order, in one query that reads no message text. It says
   * what the lines carry and nothing about who else uses a file: that is
   * {@link findAttachmentUses}. A list that is damaged (not an array of text and
   * nothing else) gives no ids, and its message is named beside them.
   *
   * @throws when the messages cannot be read: that is not "no files"
   */
  async findAttachmentIdsInChats(chatIds: readonly string[]): Promise<AttachmentsOfChats> {
    if (chatIds.length === 0) return { ids: [], unreadable: [] };
    return safeQuery(async () => {
      const list = sqlInList(chatIds);
      // A list that cannot be unpacked is read as `[0]`, so its message comes
      // back with an entry that is not text. The CASE keeps `json_type` and
      // `json_each` off text that is not JSON.
      const rows = await rawQuery<Array<{ messageId: string; fileId: string; sound: number }>>(
        `SELECT m."id" AS "messageId", named.value AS "fileId", named.type = 'text' AS "sound"
           FROM "chat_messages" AS m
          CROSS JOIN json_each(
            CASE WHEN NOT json_valid(m."attachments") THEN '[0]'
                 WHEN json_type(m."attachments") <> 'array' THEN '[0]'
                 ELSE m."attachments" END
          ) AS named
          WHERE m."chatId" IN ${list.sql}
            AND m."type" = 'message'
            AND m."attachments" IS NOT NULL
            AND m."attachments" NOT IN ('', '[]', 'null')
          ORDER BY m."createdAt", m."id", named.key`,
        list.params,
      );
      const damaged = new Set(rows.filter((row) => !row.sound).map((row) => row.messageId));
      const ids = [...new Set(rows.filter((row) => !damaged.has(row.messageId)).map((row) => row.fileId))];
      logger.debug('Attachments the messages of some chats name', { chats: chatIds.length, attachments: ids.length, unreadable: damaged.size });
      return { ids, unreadable: [...damaged] };
    }, 'Failed to list the attachments of chats', { collection: 'chat_messages', chatCount: chatIds.length });
  }

  /**
   * The id of every row of a chat, in the order of the transcript: messages,
   * system events, and rows that do not validate. No text is read.
   *
   * @throws when the messages cannot be read: that is not "the chat has none"
   */
  async findMessageIds(chatId: string): Promise<string[]> {
    return safeQuery(async () => {
      const rows = await rawQuery<Array<{ id: string }>>(
        `SELECT "id" FROM "chat_messages" WHERE "chatId" = ? ORDER BY "createdAt", rowid`,
        [chatId],
      );
      logger.debug('Message ids of a chat', { chatId, ids: rows.length });
      return rows.map((row) => row.id);
    }, 'Failed to read the ids of the messages of a chat', { chatId });
  }

  /**
   * When these messages were said: the `createdAt` of each one that is here, by
   * id, in any chat. Read straight from the column, so a message whose row does
   * not validate still has its date. An id with no row is absent.
   *
   * @throws when the messages cannot be read: that is not "none are here"
   */
  async findDatesByIds(ids: readonly string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    return safeQuery(async () => {
      const list = sqlInList(ids);
      const rows = await rawQuery<Array<{ id: string; createdAt: string }>>(
        `SELECT "id" AS id, "createdAt" AS createdAt FROM "chat_messages" WHERE "createdAt" IS NOT NULL AND "id" IN ${list.sql}`,
        list.params,
      );
      logger.debug('Message dates', { asked: ids.length, here: rows.length });
      return new Map(rows.map((row) => [row.id, row.createdAt]));
    }, 'Failed to read when messages were said', { count: ids.length });
  }

  /**
   * Which of these file ids any message, in any chat, names in its
   * `attachments`. Read straight from the column, so a message whose row or
   * list will not parse still counts as naming the file.
   *
   * @throws when the messages cannot be read: the caller deletes the files
   *   nothing names, and must not take a failed read for "named by none"
   */
  async findNamedAttachmentIds(ids: readonly string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    return safeQuery(async () => {
      // CROSS JOIN keeps `chat_messages` outermost: one pass over it however many ids.
      const rows = await rawQuery<Array<{ id: string }>>(
        `SELECT DISTINCT wanted.value AS id
           FROM "chat_messages" AS m
          CROSS JOIN json_each(?) AS wanted
          WHERE m."attachments" IS NOT NULL
            AND m."attachments" NOT IN ('', '[]', 'null')
            AND instr(m."attachments", wanted.value) > 0`,
        [JSON.stringify([...new Set(ids)])],
      );
      logger.debug('Attachments named by messages', { asked: ids.length, named: rows.length });
      return new Set(rows.map((r) => r.id));
    }, 'Failed to find which attachments messages name', { count: ids.length });
  }

  /**
   * Which messages use these files: every message, in any chat, whose
   * `attachments` name one, oldest first and each pair once. This is the rule
   * for what a use is. What a file is filed for (its link's subjects) says who
   * owns it, and is no answer to this question.
   *
   * The column is read alone, in one pass however many ids there are. So a
   * message whose row does not validate still uses its files, and one whose
   * list is damaged uses every file its text names: a doubt keeps the file.
   *
   * @throws when the messages cannot be read: a file nothing uses is deleted
   *   without a question
   */
  async findAttachmentUses(ids: readonly string[]): Promise<AttachmentUse[]> {
    const wanted = [...new Set(ids.filter(Boolean))];
    if (wanted.length === 0) return [];
    return safeQuery(async () => {
      const uses = await this.selectAttachmentUses(wanted);
      logger.debug('Messages using some files', { asked: wanted.length, uses: uses.length });
      return uses;
    }, 'Failed to find which messages use some files', { count: wanted.length, firstId: wanted[0] });
  }

  /**
   * {@link findAttachmentUses} for work that nobody waits for: one pass over the
   * messages in slices, between which others get a turn. `readTo` says how far
   * the pass came; a later call with it as `after` reads only the messages
   * stored since, which costs next to nothing, or all of them again when that
   * can no longer be told ({@link MessageMark}). An older message whose
   * `attachments` change after it was read is not seen.
   *
   * @throws when the messages cannot be read, as `findAttachmentUses` does
   */
  async findAttachmentUsesInSlices(ids: readonly string[], after: MessageMark | null = null): Promise<{ uses: AttachmentUse[]; readTo: MessageMark | null }> {
    const wanted = [...new Set(ids.filter(Boolean))];
    if (wanted.length === 0) return { uses: [], readTo: after };
    return safeQuery(async () => {
      // By message and file: a pass that begins again meets some of them twice.
      const uses = new Map<string, AttachmentUse>();
      let readTo = after;
      const slices = await forEachRow(slicesOfMessages(after), async (slice) => {
        for (const use of await this.selectAttachmentUses(wanted, slice)) uses.set(`${use.messageId} ${use.fileId}`, use);
        readTo = slice.to;
      });
      logger.debug('Messages using some files, read in slices', { asked: wanted.length, after: after?.rowid, readTo: readTo?.rowid, slices, uses: uses.size });
      return { uses: [...uses.values()], readTo };
    }, 'Failed to find which messages use some files', { count: wanted.length, firstId: wanted[0] });
  }

  /** The query behind both, over all messages or one slice of them. */
  private selectAttachmentUses(wanted: readonly string[], slice?: MessageSlice): Promise<AttachmentUse[]> {
    const list = JSON.stringify(wanted);
    // A sound list, an array of text and nothing else, is unpacked and its ids
    // looked up among the wanted ones. A damaged one cannot be, so the wanted
    // ids are looked for in its text. The CASE keeps `json_type` and
    // `json_each` off text that is not JSON.
    return rawQuery<AttachmentUse[]>(
      `SELECT DISTINCT named.value AS "fileId", m."chatId" AS "chatId", m."id" AS "messageId"
         FROM "chat_messages" AS m
        CROSS JOIN json_each(
          CASE WHEN CASE WHEN NOT json_valid(m."attachments") THEN 0
                         WHEN json_type(m."attachments") <> 'array' THEN 0
                         ELSE NOT EXISTS (SELECT 1 FROM json_each(m."attachments") AS entry WHERE entry.type <> 'text') END
               THEN m."attachments" ELSE ? END
        ) AS named
        WHERE m."type" = 'message'
          ${slice ? 'AND m.rowid > ? AND m.rowid <= ?' : ''}
          AND m."attachments" IS NOT NULL
          AND m."attachments" NOT IN ('', '[]', 'null')
          AND named.value IN (SELECT value FROM json_each(?))
          AND instr(m."attachments", named.value) > 0
        ORDER BY m."createdAt", m."id"`,
      [list, ...(slice ? [slice.after, slice.to.rowid] : []), list],
    );
  }

  /**
   * Timestamp of the most recent *played* message in a chat — one a character
   * posted as content, per `isCharacterAuthoredMessage`
   * (`@/lib/chat/chat-activity`), which is THE definition of chat activity and
   * the thing to change if this needs to move. In short: `type === 'message'`,
   * role `USER`/`ASSISTANT`, no `systemSender`, no `customAnnouncer`. Whispers
   * count; Staff announcements, announcement bubbles, and raw tool rows don't.
   *
   * Returns the ISO `createdAt` of that message, or null when the chat has no
   * played messages at all. This is the value mirrored into the chat's
   * `lastMessageAt` column (which every list and sort reads), and the value the
   * stale-chat maintenance sweep uses to decide whether a chat has gone quiet.
   */
  async getLastPlayedMessageAt(chatId: string): Promise<string | null> {
    return safeQuery(async () => {
      const messagesCollection = await this.ctx.getMessagesCollection();
      // Indexed single-row lookup — avoids loading and Zod-validating the
      // whole transcript of every chat during the daily maintenance sweep.
      const rows = await messagesCollection.find(
        { chatId, ...(CHARACTER_AUTHORED_MESSAGE_FILTER as object) } as QueryFilter,
        { sort: { createdAt: -1 } as SortSpec, limit: 1 },
      );
      const createdAt = (rows[0] as { createdAt?: unknown } | undefined)?.createdAt;
      return typeof createdAt === 'string' ? createdAt : null;
    }, 'Failed to get last played message timestamp', { chatId }, null);
  }

  /**
   * Delete a specific set of messages from a chat by ID. Returns the number
   * of messages actually removed. Used by the per-character Librarian
   * summary pipeline to sweep prior summary whispers when a fresh one is
   * about to be posted.
   *
   * A memory extraction cursor on one of them steps back to an earlier message
   * that stays, or is cleared, in the same transaction (#1122;
   * {@link moveCursorsOffDoomedMessages}). A waiting extraction job of a turn
   * that loses its opener is told where the turn's lines went (#1130;
   * {@link noteTurnsJoinedByDeletion}).
   *
   * @throws when they could not be deleted; nothing has then gone. Once they
   *   have, counters that cannot be brought up to date are logged and do not
   *   change the answer, and the change is announced all the same.
   */
  async deleteMessagesByIds(chatId: string, messageIds: string[]): Promise<number> {
    if (messageIds.length === 0) return 0;

    return safeWrite(async () => {
      // Opens the database before the raw write.
      await this.ctx.getMessagesCollection();
      const list = sqlInList(messageIds);
      // The rows that went: an id that was not there counts for nothing, and a
      // delete that removed nothing must not announce a transcript change.
      const removed = unitOfWork('main', 'Message delete', ({ db }) => {
        moveCursorsOffDoomedMessages(db, chatId, messageIds);
        noteTurnsJoinedByDeletion(db, chatId, messageIds);
        return db.prepare(`DELETE FROM "chat_messages" WHERE "chatId" = ? AND "id" IN ${list.sql}`)
          .run(chatId, ...list.params).changes;
      });

      if (removed > 0) {
        await this.afterLinesWritten(chatId, 'Messages were deleted, but the counters of their chat could not be stored', undefined, async () => {
          // Deleting the newest character-authored message must walk
          // `lastMessageAt` *backwards*, not leave it pointing at a row that no
          // longer exists — recompute from what survives.
          const counters: Partial<ChatMetadata> = {
            ...(await this.counterUpdate(chatId, 'messageCount', () => this.countVisibleMessages(chatId))),
            ...(await this.counterUpdate(chatId, 'lastMessageAt', () =>
              withStrictRepositoryFailures(() => this.getLastPlayedMessageAt(chatId)))),
          };
          if (Object.keys(counters).length > 0) await this.ctx.update(chatId, counters);
        });
        // A swept Commonplace whisper is a transcript change too — the reason
        // the version counter beats a `since=<timestamp>` cursor, which cannot
        // see a deletion at all.
        await this.afterLinesWritten(chatId, 'Messages were deleted, but the change could not be announced', undefined,
          () => this.announceTranscriptChange(chatId));
        logger.info('Messages deleted from chat', { chatId, removed, requested: messageIds.length });
      }

      return removed;
    }, 'Failed to delete messages from chat', { chatId, count: messageIds.length });
  }
}
