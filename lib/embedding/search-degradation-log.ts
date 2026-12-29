/**
 * The one door for logging a semantic search that fell back because the
 * query's embedding does not match the stored corpus (#460).
 *
 * The same mismatch has two causes with opposite advice:
 *
 * - **Drift.** The active embedding profile no longer matches the stored
 *   vectors and nothing is fixing it. Warn, and tell the operator to re-apply
 *   the profile — that is what queues the migration.
 * - **A re-embed in progress.** The profile was just switched (every fresh
 *   instance does this in the setup wizard) and the backfill is running. The
 *   mismatch is expected and clears by itself; re-applying the profile would
 *   only restart the work. Log at debug and say search is degraded until the
 *   re-embed finishes.
 *
 * Callers that catch a search error, or detect the mismatch themselves, log
 * through {@link logEmbeddingSearchDegraded} rather than choosing a level.
 */

import { logger } from '@/lib/logger'
import { getRepositories } from '@/lib/repositories/factory'
import { QUEUED_OR_RUNNING } from '@/lib/schemas/job-status-sets'
import type { BackgroundJob } from '@/lib/schemas/types'
import type { TypedQueryFilter } from '@/lib/database/interfaces'
import { getErrorMessage } from '@/lib/error-utils'

/** Job types whose presence means the corpus is being (re-)embedded. */
const REEMBED_JOB_TYPES = ['EMBEDDING_REINDEX_ALL', 'EMBEDDING_REFIT', 'EMBEDDING_GENERATE'] as const

/**
 * How long one answer is reused. A turn can hit several searches at once;
 * one COUNT per window is plenty for choosing a log level.
 */
const CACHE_TTL_MS = 10_000

let cached: { at: number; inProgress: boolean } | null = null

/**
 * Whether a re-embed of the corpus is queued or running. False when the
 * question cannot be answered (the read failed), so a genuine drift is never
 * hidden.
 */
export async function isEmbeddingReindexInProgress(): Promise<boolean> {
  const now = Date.now()
  if (cached && now - cached.at < CACHE_TTL_MS) return cached.inProgress
  let inProgress = false
  try {
    const count = await getRepositories().backgroundJobs.count({
      type: { $in: [...REEMBED_JOB_TYPES] },
      status: { $in: [...QUEUED_OR_RUNNING] },
    } as unknown as TypedQueryFilter<BackgroundJob>)
    inProgress = count > 0
  } catch (error) {
    logger.debug('Could not tell whether a re-embed is in progress; treating as not', {
      context: 'embedding.search-degradation-log',
      error: getErrorMessage(error),
    })
  }
  cached = { at: now, inProgress }
  return inProgress
}

/** Test seam: forget the cached answer. */
export function resetEmbeddingReindexProbeForTests(): void {
  cached = null
}

/** Whether a search failed because no embedding profile is set up; told by its name, as below. */
export function isEmbeddingNotSetUp(error: unknown): boolean {
  return error instanceof Error && error.name === 'EmbeddingNotSetUpError'
}

/**
 * Whether `error` is (or reports) an embedding dimension mismatch: an
 * `EmbeddingDimensionMismatchError` (`./embedding-service`), recognised by its
 * name so this module need not import the service, or an error that carries
 * its message on.
 */
export function isEmbeddingDimensionMismatch(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  return error.name === 'EmbeddingDimensionMismatchError' || /embedding dimension mismatch/i.test(error.message)
}

/**
 * Log a search that degraded. A dimension mismatch while a re-embed is queued
 * or running logs at debug with the transitional message; anything else
 * (genuine drift, or an unrelated failure) logs at warn exactly as given.
 *
 * `mismatch` says the caller already knows the cause is a dimension mismatch
 * (it compared lengths itself rather than catching the error).
 */
export async function logEmbeddingSearchDegraded(
  message: string,
  context: Record<string, unknown>,
  options: { error?: unknown; mismatch?: boolean } = {},
): Promise<void> {
  const { error, mismatch } = options
  const errorText = error === undefined ? undefined : getErrorMessage(error)
  const fields = errorText === undefined ? context : { ...context, error: errorText }
  if ((mismatch || isEmbeddingDimensionMismatch(error)) && (await isEmbeddingReindexInProgress())) {
    logger.debug(
      `${message} — a re-embed is in progress, so semantic search is degraded until it finishes`,
      fields,
    )
    return
  }
  logger.warn(message, fields)
}
