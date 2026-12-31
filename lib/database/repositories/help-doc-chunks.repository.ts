/**
 * Database Abstraction Layer - Help Document Chunks Repository
 *
 * Backend-agnostic repository for HelpDocChunk entities — the section-level
 * slices of each help document that section-precise semantic search runs over.
 */

import { HelpDocChunk } from '@/lib/schemas/help-doc-chunk.types';
import { AbstractBaseRepository } from './base.repository';
import { TypedQueryFilter } from '../interfaces';
import { rawQuery } from '../manager';
import { findTableShapeProblem } from '../table-shape';
import { getErrorMessage } from '@/lib/error-utils';
import { helpDocChunks } from '../tables/help';

/**
 * Help Document Chunks Repository
 */
export class HelpDocChunksRepository extends AbstractBaseRepository<HelpDocChunk> {
  constructor() {
    super(helpDocChunks);
  }

  /**
   * Boot-time structural check (bug 176): ensure the collection with no
   * fallback, then compare `help_doc_chunks` on disk with its schema. Its
   * migration is ledgered after the first boot, so nothing else at startup
   * would notice the table being damaged. Returns the problem, or null.
   * Never throws.
   */
  async verifyStructure(): Promise<string | null> {
    try {
      await this.getCollection();
      return await findTableShapeProblem(
        <R>(sql: string, params: unknown[]) => rawQuery<R[]>(sql, params),
        this.collectionName,
        this.schema,
      );
    } catch (error) {
      return `${this.collectionName} in main database: ${getErrorMessage(error)}`;
    }
  }

  // ============================================================================
  // Custom query methods
  // ============================================================================

  /**
   * Find every chunk belonging to one help document, in document order.
   */
  async findByDocId(docId: string): Promise<HelpDocChunk[]> {
    return this.safeQuery(
      async () => {
        const chunks = await this.findByFilter({ docId } as TypedQueryFilter<HelpDocChunk>);
        return chunks.sort((a, b) => a.chunkIndex - b.chunkIndex);
      },
      'Error finding help doc chunks by doc',
      { docId },
      []
    );
  }

  /**
   * Section and embedded-section counts for every help document that has any
   * sections, in one GROUP BY. Reads no vectors — the embedding column is only
   * tested for NULL — so the startup reconcile can find incomplete docs without
   * decoding ~700 BLOBs. Docs with no sections are absent from the map.
   *
   * @throws when they cannot be counted: a doc with no sections is sliced
   *   again, which removes the ones it has.
   */
  async countByDoc(): Promise<Map<string, { total: number; embedded: number }>> {
    return this.safeQuery(
      async () => {
        const rows = await rawQuery<
          Array<{ docId: string; total: number | bigint; embedded: number | bigint | null }>
        >(
          `SELECT "docId" AS docId,
                  COUNT(*) AS total,
                  SUM(CASE WHEN "embedding" IS NOT NULL THEN 1 ELSE 0 END) AS embedded
           FROM "help_doc_chunks"
           GROUP BY "docId"`,
          []
        );
        return new Map(
          rows.map(r => [r.docId, { total: Number(r.total), embedded: Number(r.embedded ?? 0) }])
        );
      },
      'Error counting help doc chunks by doc'
    );
  }

  /**
   * Delete every chunk belonging to one help document.
   * Called when a doc's content changes (the old slices are meaningless) and
   * when a doc is pruned, so the rows never outlive their parent even where
   * foreign-key cascade is not enforced.
   *
   * @returns the number of chunks removed
   */
  async deleteByDocId(docId: string): Promise<number> {
    return this.safeQuery(
      async () => this.deleteMany({ docId } as TypedQueryFilter<HelpDocChunk>),
      'Error deleting help doc chunks by doc',
      { docId },
      0
    );
  }

  /**
   * Replace a document's chunks wholesale, leaving every embedding null for
   * the embedding job to fill.
   *
   * Delete-then-insert rather than a diff: chunk boundaries move when the
   * prose above them changes, so matching old rows to new ones by index would
   * preserve embeddings that no longer describe their content.
   *
   * @returns the number of chunk rows written
   */
  async replaceForDoc(
    docId: string,
    chunks: ReadonlyArray<{ chunkIndex: number; heading: string | null; content: string }>
  ): Promise<number> {
    await this.deleteByDocId(docId);

    let created = 0;
    for (const chunk of chunks) {
      await this.create({
        docId,
        chunkIndex: chunk.chunkIndex,
        heading: chunk.heading,
        content: chunk.content,
        embedding: null,
      });
      created++;
    }
    return created;
  }

  /**
   * Store the embedding for one chunk.
   */
  async updateEmbedding(id: string, embedding: Float32Array): Promise<void> {
    await this.safeWrite(
      async () => {
        await this._update(id, { embedding } as Partial<HelpDocChunk>);
      },
      'Error updating help doc chunk embedding',
      { id }
    );
  }

  /**
   * Every chunk that carries a usable embedding — the corpus help search
   * scores against.
   */
  async findAllWithEmbeddings(): Promise<HelpDocChunk[]> {
    return this.safeQuery(
      async () => {
        const all = await this._findAll();
        return all.filter(chunk => chunk.embedding != null && chunk.embedding.length > 0);
      },
      'Error finding help doc chunks with embeddings',
      {},
      []
    );
  }

  /**
   * Drop the stored chunk embeddings of these documents, leaving the chunk text
   * in place. Used by a full reindex so the re-embedding pass writes into a
   * known-empty column.
   */
  async clearEmbeddingsForDocs(docIds: readonly string[]): Promise<number> {
    return this.safeQuery(
      async () => this.updateMany(
        { docId: { $in: [...docIds] } } as TypedQueryFilter<HelpDocChunk>,
        { embedding: null } as Partial<HelpDocChunk>
      ),
      'Error clearing all help doc chunk embeddings',
      {},
      0
    );
  }
}
