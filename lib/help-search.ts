/**
 * Help Search
 *
 * Runtime help documentation search using database-stored docs.
 * Help documents are synced from disk to the database and embedded
 * at runtime using the user's chosen embedding profile.
 */

import { cosineSimilarity } from '@/lib/embedding/embedding-service'
import {
  applyLiteralBoost,
  containsLiteralPhrase,
  getLiteralPhrase,
} from '@/lib/embedding/literal-boost'
import { logger } from '@/lib/logger'
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'
import { getRepositories } from '@/lib/repositories/factory'
import { ensureHelpDocsSynced } from '@/lib/help/help-doc-sync'
import { helpDocSlug } from '@/lib/help/help-doc-slug'
import type { HelpDocument, HelpDocumentWithEmbedding, HelpSearchResult } from './help-search.types'
import { getErrorMessage } from '@/lib/error-utils'

/**
 * Help Search class
 *
 * Loads and searches help documentation from the database.
 */
export class HelpSearch {
  private documents: HelpDocument[] | null = null
  private loading: Promise<void> | null = null

  /**
   * Load help documents from the database.
   * Ensures docs are synced from disk first if the collection is empty.
   *
   * @throws when the documents cannot be read, whoever asks: an empty list would
   *   be kept, and every later search of the help would find nothing.
   */
  async loadFromDatabase(): Promise<void> {
    if (this.loading) {
      return this.loading
    }

    this.loading = (async () => {
      try {
        // Ensure docs are synced from disk to DB
        await ensureHelpDocsSynced()

        const repos = getRepositories()
        const allDocs = await withStrictRepositoryFailures(() => repos.helpDocs.findAll())

        this.documents = allDocs.map(doc => ({
          id: doc.id,
          slug: helpDocSlug(doc.path),
          title: doc.title,
          path: doc.path,
          url: doc.url,
          content: doc.content,
        }))

        logger.info('Help documents loaded from database', {
          context: 'help-search',
          documentCount: this.documents.length,
        })
      } finally {
        this.loading = null
      }
    })()

    return this.loading
  }

  /**
   * Check if documents are loaded
   */
  isLoaded(): boolean {
    return this.documents !== null
  }

  /**
   * Ensure documents are loaded (lazy initialization)
   */
  private async ensureLoaded(): Promise<void> {
    if (!this.documents) {
      await this.loadFromDatabase()
    }
  }

  /**
   * Search for documents similar to the query embedding.
   * Loads embedded docs from the database and computes cosine similarity.
   *
   * If `query` is supplied and trimmed length ≥ LITERAL_BOOST_MIN_PHRASE_LENGTH,
   * documents whose title or content contains the query verbatim
   * (case-insensitive) get their cosine score boosted halfway to 1.0 — a
   * literal-text match shouldn't be outranked by a slightly-stronger
   * pure-vector neighbour.
   *
   * @param queryEmbedding - The embedding vector for the search query
   * @param limit - Maximum number of results to return (default: 5)
   * @param query - Original query text for the literal-phrase boost (optional)
   * @returns Array of search results sorted by similarity score (highest first)
   */
  async search(
    queryEmbedding: Float32Array,
    limit: number = 5,
    query?: string,
  ): Promise<HelpSearchResult[]> {
    const repos = getRepositories()
    const embeddedDocs = await repos.helpDocs.findAllWithEmbeddings()

    if (embeddedDocs.length === 0) {
      logger.warn('No embedded help docs available for search', { context: 'help-search' })
      return []
    }

    const literalPhrase = getLiteralPhrase(query)

    // Section-level scores first. A whole-document vector for a long, broad
    // page (a settings page can span a dozen subsystems) is a smear that matches
    // any specific question only weakly, so the best section's score stands in
    // for the document wherever sections exist.
    const bestSectionByDoc = await this.scoreSections(queryEmbedding)

    // Calculate similarity scores
    const results: HelpSearchResult[] = []

    for (const doc of embeddedDocs) {
      if (!doc.embedding || doc.embedding.length === 0) {
        continue
      }

      // Validate dimension match
      if (queryEmbedding.length !== doc.embedding.length) {
        continue
      }

      const docScore = cosineSimilarity(queryEmbedding, doc.embedding)
      const best = bestSectionByDoc.get(doc.id)

      // Take whichever vector spoke more strongly. The document's own score is
      // kept in play so a doc that is *broadly* on-topic isn't buried by an
      // unlucky slicing, and so docs with no chunks yet still rank at all.
      const rawScore = best ? Math.max(docScore, best.score) : docScore
      const literalHit = literalPhrase
        ? containsLiteralPhrase(doc.title, literalPhrase) ||
          containsLiteralPhrase(doc.content, literalPhrase)
        : false

      results.push({
        document: {
          id: doc.id,
          slug: helpDocSlug(doc.path),
          title: doc.title,
          path: doc.path,
          url: doc.url,
          content: doc.content,
        },
        score: literalHit ? applyLiteralBoost(rawScore) : rawScore,
        ...(best && best.score >= docScore
          ? {
            matchedSection: {
              heading: best.heading,
              content: best.content,
              chunkIndex: best.chunkIndex,
            },
          }
          : {}),
      })
    }

    return results
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
  }

  /**
   * Score every embedded section chunk against the query and keep the best one
   * per document.
   *
   * Dimension mismatches are skipped exactly as they are for documents — a
   * chunk embedded under a previous profile is unusable rather than wrong.
   * Any failure here is swallowed: section scoring is an improvement on
   * whole-document search, not a precondition for it.
   */
  private async scoreSections(
    queryEmbedding: Float32Array,
  ): Promise<Map<string, { score: number; heading: string | null; content: string; chunkIndex: number }>> {
    const best = new Map<string, { score: number; heading: string | null; content: string; chunkIndex: number }>()

    try {
      const repos = getRepositories()
      const chunks = await repos.helpDocChunks.findAllWithEmbeddings()

      for (const chunk of chunks) {
        if (!chunk.embedding || chunk.embedding.length !== queryEmbedding.length) {
          continue
        }

        const score = cosineSimilarity(queryEmbedding, chunk.embedding)
        const current = best.get(chunk.docId)
        if (!current || score > current.score) {
          best.set(chunk.docId, {
            score,
            heading: chunk.heading ?? null,
            content: chunk.content,
            chunkIndex: chunk.chunkIndex,
          })
        }
      }
    } catch (error) {
      logger.warn('Section-level help scoring failed; falling back to whole-document scores', {
        context: 'help-search',
        error: getErrorMessage(error),
      })
    }

    return best
  }

  /**
   * Get a document by its database ID or its slug
   */
  async getDocument(idOrSlug: string): Promise<HelpDocument | null> {
    await this.ensureLoaded()

    if (!this.documents) {
      return null
    }

    return (
      this.documents.find(doc => doc.id === idOrSlug || doc.slug === idOrSlug) || null
    )
  }

  /**
   * Get all documents (without embeddings for lighter weight)
   */
  async getAllDocuments(): Promise<HelpDocument[]> {
    await this.ensureLoaded()
    return this.documents || []
  }

  /**
   * Get all document titles and paths for listing
   */
  async listDocuments(): Promise<Array<{ id: string; slug: string; title: string; path: string; url: string }>> {
    await this.ensureLoaded()

    if (!this.documents) {
      return []
    }

    return this.documents.map(({ id, slug, title, path, url }) => ({
      id,
      slug,
      title,
      path,
      url,
    }))
  }

  /**
   * Invalidate the cached documents (call after sync or re-embedding)
   */
  invalidate(): void {
    this.documents = null
  }
}

// Singleton instance for convenience
let helpSearchInstance: HelpSearch | null = null

/**
 * Get the singleton HelpSearch instance
 */
export function getHelpSearch(): HelpSearch {
  if (!helpSearchInstance) {
    helpSearchInstance = new HelpSearch()
  }
  return helpSearchInstance
}

/**
 * Reset the singleton instance (for testing)
 */
export function resetHelpSearch(): void {
  helpSearchInstance = null
}
