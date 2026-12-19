/**
 * Migration: re-embed conversation chunks that hold a whisper (#698)
 *
 * A conversation chunk's stored text is the operator's view of its
 * interchange, whispers included, and until 4.19 its embedding was computed
 * from that same text. So a character's semantic search could be steered by a
 * whisper it was no party to: #692 filters the result text per seat, but the
 * ranking still came from a vector that encoded the whisper.
 *
 * The chunk embedder now embeds the room's view — only messages with no
 * whisper targets (`lib/scriptorium/chunk-embedding-text.ts`) — and leaves the
 * stored text alone. This migration retires the old vectors: every chunk that
 * includes a whispered message (by `hasWhisperTargets`, the one rule) has its
 * embedding cleared and its embedding status reset to PENDING. Nothing is
 * embedded here and no text is rewritten. The startup render reconcile
 * (`lib/startup/reconcile-conversation-rendering.ts`, every boot) then finds
 * those chats' un-embedded chunks, re-renders each chat (unchanged text, the
 * same chunks) and queues an embed for each cleared chunk, which takes the
 * room's view. A chunk with no whisper keeps its vector — its room view is its
 * stored text — and so does every chat without a whisper.
 *
 * A chunk that names no messages cannot be checked line by line; in a chat
 * with any whisper it is cleared too, and the embedder decides it the same way.
 *
 * Until the queue drains, a cleared chunk is out of semantic search (it is
 * still read by `read_conversation` and by literal text search).
 *
 * Migration ID: reembed-whisper-conversation-chunks-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { reportProgress } from '../lib/progress';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
  sqliteColumnExists,
} from '../lib/database-utils';
import { hasWhisperTargets } from '@/lib/schemas/chat.types';

const MIGRATION_ID = 'reembed-whisper-conversation-chunks-v1';

/** Message rows read per page. */
const BATCH_SIZE = 1000;

interface TargetRow {
  rowid: number;
  id: string;
  chatId: string;
  targetParticipantIds: string | null;
}

interface ChunkRow {
  id: string;
  messageIds: string | null;
  hasEmbedding: number;
}

/** Parse a JSON text column into a string list; unreadable reads as `fallback`. */
function parseIdList(value: string | null, fallback: string[] | null): string[] | null {
  if (value === null || value === undefined) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : fallback;
  } catch {
    return fallback;
  }
}

export const reembedWhisperConversationChunksMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Clear the embeddings of conversation chunks that hold a whisper, so they are re-embedded without it',
  introducedInVersion: '4.19.0',
  dependsOn: [
    'sqlite-initial-schema-v1',
    'create-conversation-tables-v1',
    'add-whisper-target-field-v1',
  ],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    if (!sqliteTableExists('conversation_chunks') || !sqliteTableExists('chat_messages')) return false;
    if (!sqliteColumnExists('chat_messages', 'targetParticipantIds')) return false;
    // True whenever the tables are there, whisper or no whisper, so that the
    // pass runs once at the first start on this release and is recorded. It
    // used to wait for a whisper to exist: on an instance with none at the
    // upgrade it stayed unrecorded, and weeks later, at the start after the
    // first whisper was sent, it cleared the vectors of chunks that current
    // code had embedded correctly (#755). With no whisper `run` clears
    // nothing.
    return true;
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    try {
      const db = getSQLiteDatabase();
      const hasStatusTable = sqliteTableExists('embedding_status');

      // 1. Every whispered message, by chat.
      const totalTargeted = (
        db
          .prepare('SELECT COUNT(*) AS n FROM "chat_messages" WHERE "targetParticipantIds" IS NOT NULL')
          .get() as { n: number }
      ).n;
      const selectTargets = db.prepare(
        `SELECT rowid AS rowid, "id" AS id, "chatId" AS chatId, "targetParticipantIds" AS targetParticipantIds
           FROM "chat_messages"
          WHERE "targetParticipantIds" IS NOT NULL AND rowid > ?
          ORDER BY rowid LIMIT ${BATCH_SIZE}`,
      );
      const whisperedByChat = new Map<string, Set<string>>();
      let scannedMessages = 0;
      let lastRowid = 0;
      for (;;) {
        const batch = selectTargets.all(lastRowid) as TargetRow[];
        if (batch.length === 0) break;
        lastRowid = batch[batch.length - 1].rowid;
        for (const row of batch) {
          // Unreadable targets read as a whisper (fail closed).
          const targets = parseIdList(row.targetParticipantIds, ['unreadable']);
          if (!hasWhisperTargets({ targetParticipantIds: targets })) continue;
          let ids = whisperedByChat.get(row.chatId);
          if (!ids) {
            ids = new Set();
            whisperedByChat.set(row.chatId, ids);
          }
          ids.add(row.id);
        }
        scannedMessages += batch.length;
        reportProgress(scannedMessages, totalTargeted, 'messages');
      }

      logger.info('Found chats with whispers', {
        context: `migrations.${MIGRATION_ID}`,
        chats: whisperedByChat.size,
        targetedMessages: totalTargeted,
      });

      // 2. Clear each affected chunk's embedding and reset its status.
      const selectChunks = db.prepare(
        `SELECT "id" AS id, "messageIds" AS messageIds,
                CASE WHEN "embedding" IS NULL THEN 0 ELSE 1 END AS hasEmbedding
           FROM "conversation_chunks" WHERE "chatId" = ?`,
      );
      const clearEmbedding = db.prepare(
        'UPDATE "conversation_chunks" SET "embedding" = NULL WHERE "id" = ?',
      );
      const resetStatus = hasStatusTable
        ? db.prepare(
          `UPDATE "embedding_status"
              SET "status" = 'PENDING', "error" = NULL, "embeddedAt" = NULL, "updatedAt" = ?
            WHERE "entityType" = 'CONVERSATION_CHUNK' AND "entityId" = ?`,
        )
        : null;

      let chunksCleared = 0;
      let statusesReset = 0;
      let chatsDone = 0;
      const now = new Date().toISOString();

      const applyChat = db.transaction((chatId: string, whispered: Set<string>) => {
        const chunks = selectChunks.all(chatId) as ChunkRow[];
        for (const chunk of chunks) {
          const ids = parseIdList(chunk.messageIds, []) ?? [];
          const affected = ids.length === 0 || ids.some((id) => whispered.has(id));
          if (!affected) continue;
          if (chunk.hasEmbedding) {
            clearEmbedding.run(chunk.id);
            chunksCleared++;
          }
          if (resetStatus) {
            statusesReset += resetStatus.run(now, chunk.id).changes;
          }
        }
      });

      for (const [chatId, whispered] of whisperedByChat) {
        applyChat(chatId, whispered);
        chatsDone++;
        reportProgress(chatsDone, whisperedByChat.size, 'conversations');
      }

      logger.info('Conversation chunks with whispers cleared for re-embedding', {
        context: `migrations.${MIGRATION_ID}`,
        chats: whisperedByChat.size,
        chunksCleared,
        statusesReset,
      });

      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: chunksCleared,
        message:
          chunksCleared > 0
            ? `Cleared ${chunksCleared} conversation chunk embedding${chunksCleared === 1 ? '' : 's'} for re-embedding without whispers`
            : 'No embedded conversation chunk held a whisper',
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      logger.error('Failed to clear whisper-bearing chunk embeddings', {
        context: `migrations.${MIGRATION_ID}`,
        error: error instanceof Error ? error.message : String(error),
      });
      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: 0,
        message: 'Failed to clear whisper-bearing conversation chunk embeddings',
        error: error instanceof Error ? error.message : String(error),
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
