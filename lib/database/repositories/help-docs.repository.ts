/**
 * Database Abstraction Layer - Help Documents Repository
 *
 * Backend-agnostic repository for HelpDoc entities.
 * Works with SQLite through the database abstraction layer.
 *
 * Handles CRUD operations for help documents used by
 * the help documentation embedding system.
 */

import { HelpDoc } from '@/lib/schemas/help-doc.types';
import { AbstractBaseRepository } from './base.repository';
import { helpDocs } from '../tables/help';

/**
 * Help Documents Repository
 *
 * Implements CRUD operations for help documents with
 * embedding storage for semantic search.
 */
export class HelpDocsRepository extends AbstractBaseRepository<HelpDoc> {
  constructor() {
    super(helpDocs);
  }

  /**
   * Every help document.
   *
   * @throws when they cannot be read: the sync makes a page for each one that
   *   is not in the answer.
   */
  async findAll(): Promise<HelpDoc[]> {
    return (await this.readEvery()).rows;
  }

  // ============================================================================
  // Custom query methods
  // ============================================================================

  /**
   * Update just the embedding field on a help document.
   * @param id The document ID
   * @param embedding The new embedding vector
   */
  async updateEmbedding(id: string, embedding: Float32Array): Promise<void> {
    await this.safeWrite(
      async () => {
        const updated = await this._update(id, {
          embedding,
        } as Partial<HelpDoc>);

        if (!updated) {
          throw new Error(`Help doc not found for embedding update: ${id}`);
        }
      },
      'Error updating help doc embedding',
      { id }
    );
  }

  /**
   * Clear the embeddings of these documents by setting them to null, for a
   * full re-embedding. They are named, because its writes land after its reads:
   * a document added meanwhile keeps its own.
   * @returns Promise<number> The number of documents modified
   */
  async clearEmbeddings(ids: readonly string[]): Promise<number> {
    return this.safeQuery(
      async () => {
        const collection = await this.getCollection();
        const result = await collection.updateMany(
          { id: { $in: [...ids] } },
          { $set: { embedding: null, updatedAt: this.getCurrentTimestamp() } }
        );

        return result.modifiedCount;
      },
      'Error clearing all help doc embeddings',
      {},
      0
    );
  }

  /**
   * Clear the embedding for a single help document.
   * Used when a doc's content changes and its embedding is no longer valid.
   * @param id The document ID
   */
  async clearAllEmbeddingsForDoc(id: string): Promise<void> {
    await this.safeWrite(
      async () => {
        await this._update(id, { embedding: null } as Partial<HelpDoc>);
      },
      'Error clearing help doc embedding',
      { id }
    );
  }

  /**
   * Find all help documents that have embeddings (non-null, non-empty array).
   * Used for semantic search over help content.
   * @returns Promise<HelpDoc[]> Array of documents with embeddings
   */
  async findAllWithEmbeddings(): Promise<HelpDoc[]> {
    return this.safeQuery(
      async () => {
        const allDocs = await this._findAll();
        return allDocs.filter(
          doc => doc.embedding != null && doc.embedding.length > 0
        );
      },
      'Error finding help docs with embeddings',
      {},
      []
    );
  }
}
