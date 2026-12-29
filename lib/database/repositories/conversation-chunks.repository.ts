/**
 * Database Abstraction Layer - Conversation Chunks Repository
 *
 * Backend-agnostic repository for ConversationChunk entities.
 * Works with SQLite through the database abstraction layer.
 *
 * Handles CRUD operations for conversation chunks used by
 * Project Scriptorium's conversation embedding system.
 * Includes BLOB column handling for vector embeddings.
 */

import {
  ConversationChunk,
  ConversationChunkInput,
} from '@/lib/schemas/types';
import { AbstractBaseRepository } from './base.repository';
import type { EveryRow } from './every-row';
import { TypedQueryFilter } from '../interfaces';
import { rawQuery } from '../manager';
import { embeddedTextHash } from '@/lib/database/embedded-text-hash';
import { logger } from '@/lib/logger';
import { sqlInList } from '../backends/sqlite/in-list';
import { decodeRow, planOf } from '../table-codec';
import { conversationChunks } from '../tables/chats';

/** How many vectors {@link ConversationChunksRepository.readVectorsForChats} reads in one statement. */
const VECTORS_PER_BATCH = 200;

const VECTOR_COLUMNS = ['id', 'chatId', 'interchangeIndex', 'participantNames', 'embedding'] as const;

/** A chunk as a search scores it: without its text. */
export type ConversationChunkVector =
  Pick<ConversationChunk, 'id' | 'chatId' | 'interchangeIndex' | 'participantNames'> & { embedding: Float32Array };

/**
 * Conversation Chunks Repository
 * Implements CRUD operations for conversation chunks with
 * chat-scoping and embedding storage.
 */
export class ConversationChunksRepository extends AbstractBaseRepository<ConversationChunk> {
  constructor() {
    super(conversationChunks);
  }

  // ============================================================================
  // Custom query methods
  // ============================================================================

  /**
   * Total + embedded chunk counts per chat in bulk. One GROUP BY query —
   * lets chat-list enrichment derive Scriptorium status without an N+1 walk
   * of `findByChatId`. Chats with zero chunks are absent from the map.
   */
  async countByChatIds(
    chatIds: string[]
  ): Promise<Map<string, { total: number; embedded: number }>> {
    return this.safeQuery(
      async () => {
        if (chatIds.length === 0) {
          return new Map<string, { total: number; embedded: number }>();
        }
        const list = sqlInList(chatIds);
        const sql = `
          SELECT chatId,
                 COUNT(*) AS total,
                 SUM(CASE WHEN embedding IS NOT NULL THEN 1 ELSE 0 END) AS embedded
          FROM conversation_chunks
          WHERE chatId IN ${list.sql}
          GROUP BY chatId
        `;
        const rows = await rawQuery<
          Array<{ chatId: string; total: number | bigint; embedded: number | bigint | null }>
        >(sql, list.params);
        return new Map(
          rows.map((r) => [
            r.chatId,
            { total: Number(r.total), embedded: Number(r.embedded ?? 0) },
          ])
        );
      },
      'Error counting conversation chunks for chats',
      { chatIdCount: chatIds.length },
      new Map<string, { total: number; embedded: number }>()
    );
  }

  /**
   * Find all chunks for a chat, ordered by interchangeIndex
   * @param chatId The chat ID
   * @returns Promise<ConversationChunk[]> Array of chunks for the chat
   */
  async findByChatId(chatId: string): Promise<ConversationChunk[]> {
    return this.safeQuery(
      async () => {
        const chunks = await this.findByFilter(
          { chatId } as TypedQueryFilter<ConversationChunk>,
          { sort: { interchangeIndex: 1 } }
        );
        return chunks;
      },
      'Error finding chunks by chat ID',
      { chatId },
      []
    );
  }

  /**
   * Every chunk of a chat, and the ones that had to be left out.
   *
   * @throws RepositoryReadError
   */
  async readEveryOfChat(chatId: string): Promise<EveryRow<ConversationChunk>> {
    return this.readEveryWhere({ chatId } as TypedQueryFilter<ConversationChunk>, { sort: { interchangeIndex: 1 } });
  }

  /**
   * Find a specific chunk by chat ID and interchange index
   * @param chatId The chat ID
   * @param interchangeIndex The interchange index
   * @returns Promise<ConversationChunk | null> The chunk if found
   */
  async findByInterchangeIndex(
    chatId: string,
    interchangeIndex: number
  ): Promise<ConversationChunk | null> {
    return this.safeQuery(
      async () => {
        return this.findOneByFilter({
          chatId,
          interchangeIndex,
        } as TypedQueryFilter<ConversationChunk>);
      },
      'Error finding chunk by interchange index',
      { chatId, interchangeIndex },
      null
    );
  }

  /**
   * Insert or update a chunk.
   * If an existing chunk is found for the chatId+interchangeIndex, it is updated;
   * otherwise a new one is created with a generated ID.
   *
   * @param input The chunk input data
   * @returns Promise<ConversationChunk> The created or updated chunk
   */
  async upsert(input: ConversationChunkInput): Promise<ConversationChunk> {
    return this.safeWrite(
      async () => {
        const existing = await this.findOneByFilter({
          chatId: input.chatId,
          interchangeIndex: input.interchangeIndex,
        } as TypedQueryFilter<ConversationChunk>);

        if (existing) {

          // Only update content fields — preserve existing embedding
          // Embeddings are managed separately via updateEmbedding()
          const updateData: Partial<ConversationChunk> = {
            content: input.content,
            participantNames: input.participantNames,
            messageIds: input.messageIds,
          };
          // Only overwrite embedding if explicitly provided (non-undefined)
          if (input.embedding !== undefined) {
            updateData.embedding = input.embedding;
          } else if (existing.content !== input.content) {
            // Content changed but no embedding supplied → the preserved vector is
            // now stale for the new text. NULL it so the render handler re-embeds
            // (its enqueue gate is `!chunk.embedding`). This is load-bearing for
            // interchange sub-chunking (Bug 17): when a formerly-oversize
            // interchange splits, every chunk at and after that point shifts to
            // new content at an existing index, and each must be re-embedded, not
            // left carrying the previous occupant's vector.
            updateData.embedding = null;
          }

          const updated = await this._update(existing.id, updateData);

          if (!updated) {
            throw new Error(`Failed to update chunk ${existing.id}`);
          }
          return updated;
        }

        // Honour a caller-supplied id on insert. The job child's repository
        // proxy hands an upsert's caller a synthetic row carrying an id it
        // assigned (`syntheticWriteResult`) and ships that same input here;
        // without this the parent minted a different id, so the id the render
        // handler queued an embedding for named no row (bug 248).
        const { id: suppliedId, ...data } = input as ConversationChunkInput & { id?: unknown };
        logger.debug('Creating conversation chunk', {
          chatId: input.chatId,
          interchangeIndex: input.interchangeIndex,
          suppliedId: typeof suppliedId === 'string',
        });
        return this._create(
          data as Omit<ConversationChunk, 'id' | 'createdAt' | 'updatedAt'>,
          typeof suppliedId === 'string' ? { id: suppliedId } : undefined
        );
      },
      'Error upserting conversation chunk',
      { chatId: input.chatId, interchangeIndex: input.interchangeIndex }
    );
  }

  /**
   * What a conversation search scores: the vector of every embedded chunk of
   * the given chats, with the light columns that say where the chunk is and
   * who speaks in it. No chunk's text is read; {@link findByIds} reads it for
   * the few that are wanted.
   *
   * One batch at a time, so the caller can give the event loop a turn between
   * two. The ids are listed first: a chunk added meanwhile is not seen, and one
   * deleted meanwhile is simply absent. A vector that cannot be decoded is left
   * out, with one warning for the read.
   *
   * @throws when the chunks cannot be read
   */
  async *readVectorsForChats(
    chatIds: readonly string[],
    batchSize: number = VECTORS_PER_BATCH,
  ): AsyncGenerator<ConversationChunkVector[], void, unknown> {
    if (batchSize <= 0) throw new Error('batchSize must be positive');
    if (chatIds.length === 0) return;
    const context = { chatCount: chatIds.length };
    const scope = sqlInList(chatIds);
    const ids = await this.safeQuery(
      async () => (await rawQuery<Array<{ id: string }>>(
        `SELECT "id" FROM "conversation_chunks" WHERE "chatId" IN ${scope.sql} AND "embedding" IS NOT NULL`,
        scope.params,
      )).map((row) => row.id),
      'Error listing embedded chunks for chats',
      context,
    );
    const unreadable: string[] = [];
    let read = 0;
    for (let start = 0; start < ids.length; start += batchSize) {
      const wanted = sqlInList(ids.slice(start, start + batchSize));
      const rows = await this.safeQuery(
        async () => rawQuery<Array<Record<string, unknown>>>(
          `SELECT ${VECTOR_COLUMNS.map((column) => `"${column}"`).join(', ')} FROM "conversation_chunks" WHERE "id" IN ${wanted.sql}`,
          wanted.params,
        ),
        'Error reading chunk vectors for chats',
        context,
      );
      const batch: ConversationChunkVector[] = [];
      for (const stored of rows) {
        const { row, faults } = decodeRow(planOf(conversationChunks), stored, VECTOR_COLUMNS);
        if (faults.some((fault) => fault.column === 'embedding')) {
          unreadable.push(String(stored.id));
          continue;
        }
        const { embedding, participantNames } = row as Partial<ConversationChunk>;
        // Cleared since the ids were listed, or an old empty one.
        if (!embedding || embedding.length === 0) continue;
        batch.push({
          id: stored.id as string,
          chatId: stored.chatId as string,
          interchangeIndex: stored.interchangeIndex as number,
          participantNames: Array.isArray(participantNames) ? participantNames : [],
          embedding,
        });
      }
      read += batch.length;
      if (batch.length > 0) yield batch;
    }
    if (unreadable.length > 0) {
      logger.warn('Left conversation chunks whose vector cannot be read out of a search', {
        ...context,
        skipped: unreadable.length,
        chunkIds: unreadable.slice(0, 5),
      });
    }
    logger.debug('Read chunk vectors for chats', { ...context, chunks: read });
  }

  /**
   * The embedded chunks of these chats made from any of these messages, and
   * those that name no message at all, of which nobody can tell.
   *
   * @throws when the chunks cannot be read
   */
  async findIdsMadeFromMessages(chatIds: readonly string[], messageIds: readonly string[]): Promise<Set<string>> {
    if (chatIds.length === 0) return new Set();
    return this.safeQuery(
      async () => {
        const scope = sqlInList(chatIds);
        const messages = messageIds.length > 0 ? sqlInList(messageIds) : null;
        // The CASE keeps a damaged list from failing the whole read.
        const fromMessages = messages
          ? ` OR EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid("messageIds") THEN "messageIds" ELSE '[]' END)
                          WHERE value IN ${messages.sql})`
          : '';
        const rows = await rawQuery<Array<{ id: string }>>(
          `SELECT "id" FROM "conversation_chunks"
            WHERE "chatId" IN ${scope.sql} AND "embedding" IS NOT NULL
              AND (COALESCE("messageIds", '') IN ('', '[]')${fromMessages})`,
          [...scope.params, ...(messages?.params ?? [])],
        );
        logger.debug('Found chunks made from messages', {
          chatCount: chatIds.length,
          messages: messageIds.length,
          chunks: rows.length,
        });
        return new Set(rows.map((row) => row.id));
      },
      'Error finding chunks made from messages',
      { chatCount: chatIds.length, messages: messageIds.length },
    );
  }

  /**
   * Whole chunks, their text included, in no particular order. An id with no
   * row is left out.
   *
   * @throws when the chunks cannot be read
   */
  async findByIds(ids: readonly string[]): Promise<ConversationChunk[]> {
    if (ids.length === 0) return [];
    const chunks = await this.findByFilterOrThrow({ id: { $in: [...ids] } } as TypedQueryFilter<ConversationChunk>);
    logger.debug('Read conversation chunks by id', { asked: ids.length, found: chunks.length });
    return chunks;
  }

  /**
   * Delete all chunks for a chat
   * @param chatId The chat ID
   */
  async deleteAllForChat(chatId: string): Promise<void> {
    await this.safeWrite(
      async () => {
        const count = await this.deleteMany({ chatId } as TypedQueryFilter<ConversationChunk>);
      },
      'Error deleting all chunks for chat',
      { chatId }
    );
  }

  /**
   * How many chunks name a chat that no longer exists (#699). Throws when the
   * tables cannot be read: an unreadable table must never look like a clean one.
   */
  async countOrphaned(): Promise<number> {
    return this.safeQuery(
      async () => {
        const rows = await rawQuery<Array<{ n: number }>>(
          `SELECT COUNT(*) AS n FROM "conversation_chunks" cc
           WHERE NOT EXISTS (SELECT 1 FROM "chats" c WHERE c."id" = cc."chatId")`,
        );
        const n = rows[0]?.n ?? 0;
        logger.debug('Counted orphaned conversation chunks', { orphaned: n });
        return n;
      },
      'Error counting orphaned conversation chunks'
    );
  }

  /**
   * Delete every chunk whose chat no longer exists (#699) — left behind by a
   * chat delete that did not reach them. Their embedding status rows are
   * collected by `pruneEmbeddingStatus`, which the maintenance sweep runs
   * after this. Parent-side (the daily sweep). Throws when the delete fails.
   *
   * @returns how many chunks went
   */
  async deleteOrphaned(): Promise<number> {
    return this.safeWrite(
      async () => {
        const result = await rawQuery<{ changes?: number }>(
          `DELETE FROM "conversation_chunks"
           WHERE NOT EXISTS (SELECT 1 FROM "chats" c WHERE c."id" = "conversation_chunks"."chatId")`,
        );
        const deleted = result?.changes ?? 0;
        logger.debug('Deleted orphaned conversation chunks', { deleted });
        return deleted;
      },
      'Error deleting orphaned conversation chunks'
    );
  }

  /**
   * Delete some of one chat's chunks by id: the ones a re-render no longer
   * produces (#699). Scoped to the chat so a stray id from elsewhere is never
   * touched. The caller removes their embedding status rows beside this.
   *
   * @returns how many rows went (the synthetic `undefined` in the job child)
   */
  async deleteByIdsForChat(chatId: string, ids: readonly string[]): Promise<number> {
    if (ids.length === 0) return 0;
    return this.safeWrite(
      async () => {
        const deleted = await this.deleteMany({ chatId, id: { $in: [...ids] } } as TypedQueryFilter<ConversationChunk>);
        logger.debug('Deleted conversation chunks a render no longer produces', { chatId, asked: ids.length, deleted });
        return deleted;
      },
      'Error deleting conversation chunks by id',
      { chatId, count: ids.length }
    );
  }

  /**
   * Update the embedding vector for a chunk.
   *
   * With `expectedTextHash` (an embedding job's write), the vector lands only
   * if the chunk's current text still hashes to what was embedded; a chunk
   * rewritten or deleted since the job read it is left alone, and the job
   * that the rewrite enqueued embeds the new text. Without it the write is
   * unconditional and a missing chunk throws.
   *
   * @returns whether the vector was written
   */
  async updateEmbedding(
    id: string,
    embedding: Float32Array,
    options: { expectedTextHash?: string } = {}
  ): Promise<boolean> {
    return this.safeWrite(
      async () => {
        if (options.expectedTextHash !== undefined) {
          const current = await this.readForUpdate(id);
          if (!current || embeddedTextHash(current.content) !== options.expectedTextHash) {
            logger.debug('Skipped a stale embedding write: the chunk changed since it was embedded', {
              id,
              reason: current ? 'text-changed' : 'chunk-gone',
            });
            return false;
          }
        }
        const updated = await this._update(id, {
          embedding,
        } as Partial<ConversationChunk>);

        if (!updated) {
          throw new Error(`Chunk not found for embedding update: ${id}`);
        }
        return true;
      },
      'Error updating chunk embedding',
      { id }
    );
  }

  /**
   * Drop a chunk's embedding: the chunk has nothing the room may be shown
   * (every message in it is a whisper), so no vector may stand for it (#698).
   * With `expectedTextHash`, only while the chunk still holds the text that
   * was judged; a chunk re-rendered since is left to its own job.
   *
   * @returns whether the embedding was cleared
   */
  async clearEmbedding(
    id: string,
    options: { expectedTextHash?: string } = {}
  ): Promise<boolean> {
    return this.safeWrite(
      async () => {
        const current = await this.readForUpdate(id);
        if (!current) {
          logger.debug('Chunk gone before its embedding could be cleared', { id });
          return false;
        }
        if (options.expectedTextHash !== undefined && embeddedTextHash(current.content) !== options.expectedTextHash) {
          logger.debug('Skipped a stale embedding clear: the chunk changed since it was judged', { id });
          return false;
        }
        await this._update(id, { embedding: null } as Partial<ConversationChunk>);
        logger.debug('Cleared chunk embedding', { id });
        return true;
      },
      'Error clearing chunk embedding',
      { id }
    );
  }
}
