/**
 * Which entities can never be embedded, for the start-up repairs, which read
 * the raw handle.
 *
 * `embedding_status` is FAILED for two kinds of failure: one that will come
 * back (too long, empty, a model that answers NaN), and the last attempt of one
 * that may not (a provider that was down). A repair leaves out the first, or it
 * would pay for the same failure at every start, and takes up the second.
 * Only the stored error tells them apart, and {@link embeddingFailureKind} is
 * its one judge, so no query may exclude rows by the status alone.
 * `EmbeddingStatusRepository.listUnembeddableEntityIds` is the same answer for
 * callers with a repository.
 *
 * @module embedding/unembeddable
 */

import type { Database } from 'better-sqlite3'
import type { EmbeddableEntityType } from '@/lib/schemas/types'
import { logger } from '@/lib/logger'
import { embeddingFailureKind } from './failure-kind'

/** The ids of `entityType` that can never be embedded under `profileId`. `db` is the main database. */
export function listUnembeddableIds(db: Database, entityType: EmbeddableEntityType, profileId: string): string[] {
  const failed = db
    .prepare(
      `SELECT entityId, error FROM embedding_status
       WHERE entityType = ? AND profileId = ? AND status = 'FAILED'`,
    )
    .all(entityType, profileId) as Array<{ entityId: string; error: string | null }>
  const ids = failed.filter((row) => embeddingFailureKind(row.error) === 'permanent').map((row) => row.entityId)
  logger.debug('Listed entities that can never be embedded', {
    context: 'embedding.unembeddable',
    entityType,
    profileId,
    failed: failed.length,
    unembeddable: ids.length,
  })
  return ids
}
