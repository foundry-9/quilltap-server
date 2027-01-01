/**
 * Document Mount Chunks Repository
 *
 * Backend-agnostic repository for DocMountChunk entities. Chunks are now
 * keyed by linkId — one set of chunks per (mountPoint, relativePath) hard
 * link, so two consumers hard-linking the same content can re-extract /
 * re-embed independently.
 *
 * Includes BLOB column handling for vector embeddings — the `embedding`
 * column stores Float32 BLOBs that need special deserialization.
 *
 * When the mount index DB is in degraded mode, getCollection() throws and
 * all safeQuery fallbacks kick in.
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import {
  DocMountChunk,
  EDITABLE_TEXT_FILE_TYPES,
} from '@/lib/schemas/mount-index.types';
import { AbstractDedicatedDbRepository } from './dedicated-db.repository';
import type { EveryRow } from './every-row';
import { HeldUploadError } from './held-upload-error';
import { TypedQueryFilter } from '../interfaces';
import { requireMountIndexDb } from '../backends/sqlite/mount-index-guard';
import { unitOfWork } from '../unit-of-work';
import { resetLinkChunksTx } from './doc-mount-file-links.repository';
import { invalidateMountPoint } from '@/lib/mount-index/mount-chunk-cache';
import { LIKE_ESCAPE_CHAR, likeContainsPattern } from './like-escape';
import { embeddedTextHash } from '@/lib/database/embedded-text-hash';
import { logger } from '@/lib/logger';
import { docMountChunks } from '../tables/mount-index';

/**
 * A chunk matched by {@link DocMountChunksRepository.searchContent}, already
 * joined to its link row so the caller can render the document's location
 * without a second lookup. One row per document, not per chunk.
 */
export interface DocMountChunkTextMatch {
  linkId: string;
  mountPointId: string;
  relativePath: string;
  fileName: string;
  updatedAt: string;
  chunkIndex: number;
  content: string;
  headingContext: string | null;
}

export class DocMountChunksRepository extends AbstractDedicatedDbRepository<DocMountChunk> {
  constructor() {
    super(docMountChunks, { acquireDb: requireMountIndexDb });
  }

  /**
   * Extra DDL, run once after the generated statements on first access.
   */
  protected override onTableEnsured(db: DatabaseType): void {
    db.exec(
      `CREATE INDEX IF NOT EXISTS "idx_${this.collectionName}_linkId" ` +
      `ON "${this.collectionName}" ("linkId")`
    );
    db.exec(
      `CREATE INDEX IF NOT EXISTS "idx_${this.collectionName}_mp" ` +
      `ON "${this.collectionName}" ("mountPointId")`
    );
  }

  // ============================================================================
  // Abstract method implementations
  // ============================================================================

  /**
   * Delete one chunk and drop the cached chunks of the store it was filed
   * under. The store is read off the row first: a chunk id says nothing about
   * which store to invalidate.
   */
  async delete(id: string): Promise<boolean> {
    const mountPointId = await this.withRawDb(
      null,
      (db) => (db.prepare(
        'SELECT mountPointId FROM doc_mount_chunks WHERE id = ?'
      ).get(id) as { mountPointId: string } | undefined)?.mountPointId ?? null,
      'Error finding a chunk\'s mount point before deleting it',
      { id },
      'rethrow',
    );
    const deleted = await this._delete(id);
    if (deleted && mountPointId) {
      invalidateMountPoint(mountPointId);
    }
    logger.debug('Deleted doc mount chunk', { id, mountPointId, deleted });
    return deleted;
  }

  // ============================================================================
  // Custom query methods
  // ============================================================================

  /**
   * Find all chunks for a link, ordered by chunkIndex.
   */
  async findByLinkId(linkId: string): Promise<DocMountChunk[]> {
    return this.safeQuery(
      async () => {
        const results = await this.findByFilter(
          { linkId } as TypedQueryFilter<DocMountChunk>,
          { sort: { chunkIndex: 1 } }
        );
        return results;
      },
      'Error finding chunks by link ID',
      { linkId },
      []
    );
  }

  /**
   * Find all chunks for a mount point.
   */
  async findByMountPointId(mountPointId: string): Promise<DocMountChunk[]> {
    return this.safeQuery(
      async () => this.findByFilter({ mountPointId } as TypedQueryFilter<DocMountChunk>),
      'Error finding chunks by mount point ID',
      { mountPointId },
      []
    );
  }

  /**
   * Every chunk of a store, and the ones that had to be left out.
   *
   * @throws RepositoryReadError
   */
  async readEveryOfMountPoint(mountPointId: string): Promise<EveryRow<DocMountChunk>> {
    return this.readEveryWhere({ mountPointId } as TypedQueryFilter<DocMountChunk>);
  }

  /**
   * How many chunks a store holds, counted in SQL. Null when the mount index
   * cannot be read. For the stats pass, which used to hydrate every chunk
   * (embedding included) to take the length of the list.
   */
  async countByMountPointId(mountPointId: string): Promise<number | null> {
    return this.withRawDb(
      null,
      (db) => (db.prepare(
        'SELECT COUNT(*) AS count FROM doc_mount_chunks WHERE mountPointId = ?'
      ).get(mountPointId) as { count: number }).count,
      'Error counting chunks by mount point ID',
      { mountPointId }
    );
  }

  /**
   * The id and link of every chunk in a store that has no vector yet — what
   * the embedding pass needs, without decoding the vectors of the chunks that
   * have one. A pass runs after every write to a store, and decoding the
   * whole store's vectors each time is most of what a burst of writes used
   * to cost in memory. Throws when they cannot be read.
   */
  async findUnembeddedByMountPointId(
    mountPointId: string,
  ): Promise<Array<{ id: string; linkId: string }>> {
    return this.withRawDb(
      [],
      (db) => db.prepare(
        `SELECT id, linkId FROM doc_mount_chunks
         WHERE mountPointId = ? AND (embedding IS NULL OR length(embedding) = 0)`
      ).all(mountPointId) as Array<{ id: string; linkId: string }>,
      'Error finding unembedded chunks by mount point ID',
      { mountPointId },
      'rethrow',
    );
  }

  /**
   * How many chunks of a store have no vector, counted in SQL without reading a
   * vector. Throws when they cannot be counted.
   */
  async countUnembeddedByMountPointId(mountPointId: string): Promise<number> {
    return this.withRawDb(
      0,
      (db) => (db.prepare(
        `SELECT COUNT(*) AS count FROM doc_mount_chunks
         WHERE mountPointId = ? AND (embedding IS NULL OR length(embedding) = 0)`
      ).get(mountPointId) as { count: number }).count,
      'Error counting the chunks without a vector',
      { mountPointId },
      'rethrow',
    );
  }

  /**
   * Count embedded chunks per mount point without hydrating the embeddings.
   * Single GROUP BY query — avoids the multi-megabyte BLOB decode that
   * findAllWithEmbeddingsByMountPointIds incurs when the caller only wants
   * counts (e.g. the Scriptorium settings UI).
   */
  async countEmbeddedByMountPointIds(mountPointIds: string[]): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    if (mountPointIds.length === 0) return result;

    return this.withRawDb(
      result,
      async (db) => {
        const placeholders = mountPointIds.map(() => '?').join(',');
        const rows = db.prepare(
          `SELECT mountPointId, COUNT(*) AS count
           FROM doc_mount_chunks
           WHERE mountPointId IN (${placeholders}) AND embedding IS NOT NULL
           GROUP BY mountPointId`
        ).all(...mountPointIds) as { mountPointId: string; count: number }[];

        for (const row of rows) {
          result.set(row.mountPointId, row.count);
        }
        return result;
      },
      'Error counting embedded chunks by mount point IDs',
      { mountPointIdCount: mountPointIds.length }
    );
  }

  /**
   * Substring-search chunk text across a set of mount points, returning one
   * row per matching document (the lowest-index matching chunk). Powers the
   * content half of the global search bar's Documents chip
   * ({@link ../../mount-index/document-text-search}).
   *
   * The `GROUP BY c.linkId` with `MIN(c.chunkIndex)` relies on SQLite's
   * documented bare-column rule: when a query has a single `min()`/`max()`
   * aggregate, the bare columns come from the row that produced it — so
   * `content` and `headingContext` belong to the earliest matching chunk, not
   * an arbitrary one. `l.*` columns are constant within a group (the join is
   * 1:1 on linkId).
   *
   * Scoped to {@link EDITABLE_TEXT_FILE_TYPES} to match
   * `searchByNameOrPath`; `%`/`_` in the user's query are escaped so they
   * match literally, and `LIMIT` caps the scan.
   */
  async searchContent(
    query: string,
    mountPointIds: string[],
    limit: number
  ): Promise<DocMountChunkTextMatch[]> {
    if (mountPointIds.length === 0 || query.length === 0) return [];
    return this.withRawDb(
      [],
      async (db) => {
        const placeholders = mountPointIds.map(() => '?').join(',');
        const typePlaceholders = EDITABLE_TEXT_FILE_TYPES.map(() => '?').join(',');
        const pattern = likeContainsPattern(query);

        const rows = db.prepare(
          `SELECT c.linkId AS linkId,
                  MIN(c.chunkIndex) AS chunkIndex,
                  c.content AS content,
                  c.headingContext AS headingContext,
                  l.mountPointId AS mountPointId,
                  l.relativePath AS relativePath,
                  l.fileName AS fileName,
                  l.updatedAt AS updatedAt
             FROM doc_mount_chunks c
             JOIN doc_mount_file_links l ON l.id = c.linkId
             JOIN doc_mount_files f ON f.id = l.fileId
            WHERE c.mountPointId IN (${placeholders})
              AND f.fileType IN (${typePlaceholders})
              AND LOWER(c.content) LIKE ? ESCAPE '${LIKE_ESCAPE_CHAR}'
            GROUP BY c.linkId
            ORDER BY l.updatedAt DESC
            LIMIT ?`
        ).all(
          ...mountPointIds,
          ...EDITABLE_TEXT_FILE_TYPES,
          pattern,
          limit
        ) as DocMountChunkTextMatch[];

        return rows;
      },
      'Error searching chunk content',
      { mountPointIdCount: mountPointIds.length, queryLength: query.length }
    );
  }

  /**
   * Find all chunks with non-null embeddings for a set of mount point IDs. An
   * empty answer means that they have none: it is kept by the chunk cache.
   *
   * @throws RepositoryReadError
   */
  async findAllWithEmbeddingsByMountPointIds(mountPointIds: string[]): Promise<DocMountChunk[]> {
    return this.safeQuery(
      async () => {
        if (mountPointIds.length === 0) {
          return [];
        }

        const allChunks: DocMountChunk[] = [];
        for (const mountPointId of mountPointIds) {
          const chunks = await this.findByFilterOrThrow(
            { mountPointId } as TypedQueryFilter<DocMountChunk>
          );
          allChunks.push(...chunks);
        }

        const withEmbeddings = allChunks.filter(
          chunk => chunk.embedding != null && chunk.embedding.length > 0
        );

        return withEmbeddings;
      },
      'Error finding chunks with embeddings by mount point IDs',
      { mountPointIdCount: mountPointIds.length }
    );
  }

  /**
   * NULL out the embedding for every chunk of a link without deleting the
   * chunk rows. Used to enforce `embed:false`: the chunk text survives for
   * non-RAG uses and can be re-embedded if the flag flips back, but the
   * vectors are gone so the document can't surface in semantic retrieval.
   * Returns the number of chunks whose embedding was cleared (already-NULL
   * rows are not recounted). Invalidates the mount-chunk cache when it
   * actually clears anything. Throws when they could not be cleared.
   */
  async clearEmbeddingsByLinkId(linkId: string): Promise<number> {
    return this.withRawDb(
      0,
      async (db) => {
        const mp = db.prepare(
          'SELECT mountPointId FROM doc_mount_chunks WHERE linkId = ? LIMIT 1'
        ).get(linkId) as { mountPointId: string } | undefined;

        const res = db.prepare(
          'UPDATE doc_mount_chunks SET embedding = NULL WHERE linkId = ? AND embedding IS NOT NULL'
        ).run(linkId);

        if (res.changes > 0 && mp?.mountPointId) {
          invalidateMountPoint(mp.mountPointId);
        }
        return res.changes;
      },
      'Error clearing embeddings by link ID',
      { linkId },
      'write',
    );
  }

  /**
   * NULL out the vectors of these chunks, each only while its row is as it was
   * read: a chunk that got a new vector since keeps it. For a job, whose writes
   * land after everything it read. Invalidates the mount-chunk cache of every
   * store it clears anything in. Throws when they could not be cleared.
   *
   * @returns how many vectors were cleared
   */
  async clearVectorsIfUnchanged(chunks: ReadonlyArray<Pick<DocMountChunk, 'id' | 'mountPointId' | 'updatedAt'>>): Promise<number> {
    await this.ensureRawDb();
    const { cleared, touched } = unitOfWork('mountIndex', 'Clearing chunk vectors', ({ db }) => {
      const clear = db.prepare('UPDATE doc_mount_chunks SET embedding = NULL WHERE id = ? AND updatedAt = ? AND embedding IS NOT NULL');
      const stores = new Set<string>();
      let count = 0;
      for (const { id, mountPointId, updatedAt } of chunks) {
        if (clear.run(id, updatedAt).changes === 0) continue;
        count++;
        stores.add(mountPointId);
      }
      return { cleared: count, touched: stores };
    });
    for (const store of touched) invalidateMountPoint(store);
    logger.debug('Cleared the vectors of chunks that have not changed since they were read', { asked: chunks.length, cleared });
    return cleared;
  }

  /**
   * Delete all chunks for a link.
   */
  async deleteByLinkId(linkId: string): Promise<number> {
    return this.safeWrite(
      async () => {
        const sample = await this.findByFilter(
          { linkId } as TypedQueryFilter<DocMountChunk>,
          { limit: 1 }
        );
        const mountPointId = sample[0]?.mountPointId;
        const count = await this.deleteMany(
          { linkId } as TypedQueryFilter<DocMountChunk>
        );
        if (mountPointId) {
          invalidateMountPoint(mountPointId);
        }
        return count;
      },
      'Error deleting chunks by link ID',
      { linkId }
    );
  }

  /**
   * Replace every chunk of one link with `chunks`, and set the link's
   * `chunkCount` to match, in one synchronous transaction. This is how an
   * indexer writes a file's chunks (#400): a delete followed by row-by-row
   * inserts, each its own await, let two indexers of one file interleave and
   * leave both sets behind, and let a reader see the file half-chunked.
   * Nothing here awaits inside the transaction, so nothing else on the
   * connection can join it; inside the job applier's own transaction it nests
   * as a savepoint. Every embedding starts null for the embedding job to fill.
   *
   * Throws when the mount index cannot be written: an indexer must not go on
   * to record the file as indexed. Its return (the count written) is the
   * synthetic `undefined` in the job child, so no caller may depend on it.
   *
   * `forDiskFile` is for the chunks of a file on disk, and is the sha256 of its bytes.
   * An upload can take the entry over meanwhile, and its bytes are only in the
   * database: the text of another file is then not written onto it. Checked in
   * the same transaction, which changes nothing.
   *
   * @param chunks the chunker's output, in order; `[]` retires the link's chunks
   * @throws HeldUploadError when `forDiskFile` is given and the link is an upload with other bytes
   * @returns how many chunk rows were written
   */
  async replaceForLink(
    linkId: string,
    mountPointId: string,
    chunks: ReadonlyArray<Pick<DocMountChunk, 'chunkIndex' | 'content' | 'tokenCount' | 'headingContext'>>,
    { forDiskFile }: { forDiskFile?: string } = {},
  ): Promise<number> {
    await this.ensureRawDb();
    const now = this.getCurrentTimestamp();
    // Validated before the transaction opens, so a bad row refuses the whole
    // replace without anything having been dropped.
    const rows = chunks.map(chunk => this.validate({
      id: this.generateId(),
      linkId,
      mountPointId,
      chunkIndex: chunk.chunkIndex,
      content: chunk.content,
      tokenCount: chunk.tokenCount,
      headingContext: chunk.headingContext ?? null,
      embedding: null,
      createdAt: now,
      updatedAt: now,
    }));

    const { dropped, touched } = unitOfWork('mountIndex', 'Chunk replacement', ({ db }) => {
      if (forDiskFile !== undefined) {
        const held = db.prepare(
          `SELECT l.relativePath FROM doc_mount_file_links l JOIN doc_mount_files f ON f.id = l.fileId
            WHERE l.id = ? AND f.source = 'database' AND f.sha256 <> ?`
        ).get(linkId, forDiskFile) as { relativePath: string } | undefined;
        if (held) {
          logger.debug('replaceForLink: the link is an upload\'s by now; its chunks are kept', { linkId, mountPointId });
          throw new HeldUploadError(held.relativePath);
        }
      }
      const insert = db.prepare(
        `INSERT INTO doc_mount_chunks
           (id, linkId, mountPointId, chunkIndex, content, tokenCount, headingContext, embedding, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`
      );
      const formerStores = db.prepare(
        'SELECT DISTINCT mountPointId FROM doc_mount_chunks WHERE linkId = ?'
      );
      const stores = (formerStores.all(linkId) as { mountPointId: string }[]).map(r => r.mountPointId);
      const gone = resetLinkChunksTx(db, linkId, rows.length);
      for (const row of rows) {
        insert.run(
          row.id, row.linkId, row.mountPointId, row.chunkIndex, row.content,
          row.tokenCount, row.headingContext ?? null, row.createdAt, row.updatedAt,
        );
      }
      return { dropped: gone, touched: new Set([...stores, mountPointId]) };
    });

    // After the commit: a cached copy dropped earlier could be refilled from
    // the rows being replaced.
    for (const store of touched) invalidateMountPoint(store);

    logger.debug('Replaced a link\'s chunks', {
      linkId,
      mountPointId,
      dropped,
      written: rows.length,
    });
    return rows.length;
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
        } as Partial<DocMountChunk>);

        if (!updated) {
          throw new Error(`Doc mount chunk not found for embedding update: ${id}`);
        }

        // Invalidate the in-memory mount-chunk cache: until embedding lands,
        // findAllWithEmbeddingsByMountPointIds excludes this chunk, so the
        // cache that powers searchDocumentChunks won't surface it on its own.
        invalidateMountPoint(updated.mountPointId);
        return true;
      },
      'Error updating doc mount chunk embedding',
      { id }
    );
  }

  /**
   * Bulk insert multiple chunks. The ORM does not support native bulk
   * insert, so this iterates and calls _create for each chunk.
   */
  async bulkInsert(
    chunks: Array<Omit<DocMountChunk, 'id' | 'createdAt' | 'updatedAt'>>
  ): Promise<DocMountChunk[]> {
    return this.safeWrite(
      async () => {
        const created: DocMountChunk[] = [];
        for (const chunk of chunks) {
          const result = await this._create(chunk);
          created.push(result);
        }

        // Invalidate the mount-chunk cache for every mount touched. See
        // updateEmbedding for the cache-staleness reasoning.
        const touchedMounts = new Set<string>();
        for (const chunk of chunks) {
          if (chunk.mountPointId) touchedMounts.add(chunk.mountPointId);
        }
        for (const mountPointId of touchedMounts) {
          invalidateMountPoint(mountPointId);
        }

        return created;
      },
      'Error bulk inserting doc mount chunks',
      { count: chunks.length }
    );
  }
}
