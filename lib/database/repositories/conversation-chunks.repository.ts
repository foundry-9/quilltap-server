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
  ConversationChunkSchema,
} from '@/lib/schemas/types';
import { AbstractBaseRepository } from './base.repository';
import { TypedQueryFilter, DatabaseCollection } from '../interfaces';
import { rawQuery, registerBlobColumns } from '../manager';
import { embeddedTextHash } from '@/lib/embedding/embedded-text-hash';
import { logger } from '@/lib/logger';
import { sqlInList } from '../backends/sqlite/in-list';

/**
 * Conversation Chunks Repository
 * Implements CRUD operations for conversation chunks with
 * chat-scoping and embedding storage.
 */
export class ConversationChunksRepository extends AbstractBaseRepository<ConversationChunk> {
  constructor() {
    super('conversation_chunks', ConversationChunkSchema);
  }

  /**
   * Override getCollection to register blob columns for embedding.
   * The embedding column stores Float32 BLOBs.
   * Without this registration, BLOB embeddings are not deserialized to number[] and fail
   * Zod validation, causing chunks to be silently filtered out.
   *
   * Registration is keyed to the backend, so it is re-asserted on every call
   * rather than remembered on this instance: a repository outlives the backend
   * it first ran against (reconnect, or a dev-server reload), and a stale
   * "already registered" flag would leave the fresh backend without blob
   * handling — the write path would then persist an index-keyed object in place
   * of the BLOB and corrupt the embedding. Merging an already-registered column
   * is a no-op, so re-asserting is cheap. (Same rationale as `HelpDocsRepository`.)
   */
  protected async getCollection(): Promise<DatabaseCollection<ConversationChunk>> {
    await registerBlobColumns('conversation_chunks', ['embedding']);
    return super.getCollection();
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
    return this.safeQuery(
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
   * The embedded chunks of the given chats — what Scriptorium conversation
   * search scores. Filtered in SQL on the indexed `chatId` and a non-null
   * embedding, so no other chat's chunks are read or decoded.
   * @param chatIds The chats to read
   * @returns Promise<ConversationChunk[]> Their chunks that carry an embedding
   */
  async findWithEmbeddingsForChats(chatIds: readonly string[]): Promise<ConversationChunk[]> {
    if (chatIds.length === 0) return [];
    return this.safeQuery(
      async () => {
        const chunks = await this.findByFilter({
          chatId: { $in: [...chatIds] },
          embedding: { $exists: true },
        } as TypedQueryFilter<ConversationChunk>);
        const embedded = chunks.filter(chunk => chunk.embedding != null && chunk.embedding.length > 0);
        logger.debug('Embedded conversation chunks read for chats', {
          chatCount: chatIds.length,
          chunks: embedded.length,
        });
        return embedded;
      },
      'Error finding embedded chunks for chats',
      { chatCount: chatIds.length },
      []
    );
  }

  /**
   * Delete all chunks for a chat
   * @param chatId The chat ID
   */
  async deleteAllForChat(chatId: string): Promise<void> {
    await this.safeQuery(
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
    return this.safeQuery(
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
    return this.safeQuery(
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
    return this.safeQuery(
      async () => {
        if (options.expectedTextHash !== undefined) {
          const current = await this.findById(id);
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
    return this.safeQuery(
      async () => {
        const current = await this.findById(id);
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
