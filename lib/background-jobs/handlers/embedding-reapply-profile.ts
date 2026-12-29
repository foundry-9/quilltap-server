/**
 * Embedding Re-apply Profile Job Handler
 *
 * Walks every embedding-bearing table in the system and rewrites stored
 * Float32 BLOBs to match the active profile's `truncateToDimensions` and
 * `normalizeL2` settings. Pure local rewrite — never calls a provider.
 *
 * The handler runs in the job child, which only reads; it asks the parent to
 * do the rewrite over host-RPC (`requestEmbeddingProfileReapply`) and writes
 * nothing itself (#430).
 *
 * Use case: the user shrunk a Matryoshka profile from 4096d → 1024d and
 * wants the existing corpus brought into compliance without re-embedding.
 *
 * @module background-jobs/handlers/embedding-reapply-profile
 */

import { BackgroundJob } from '@/lib/schemas/types'
import { getRepositories } from '@/lib/repositories/factory'
import { logger } from '@/lib/logger'
import { isDefaultEmbeddingProfile } from '@/lib/embedding/default-profile'
import { requestEmbeddingProfileReapply } from '@/lib/embedding/reapply-profile'
import type { EmbeddingReapplyProfilePayload } from '../queue-service'

export async function handleEmbeddingReapplyProfile(job: BackgroundJob): Promise<void> {
  const payload = job.payload as unknown as EmbeddingReapplyProfilePayload
  const repos = getRepositories()

  logger.info('[EmbeddingReapplyProfile] Starting', {
    jobId: job.id,
    profileId: payload.profileId,
  })

  const profile = await repos.embeddingProfiles.findById(payload.profileId)
  if (!profile) {
    throw new Error(`Embedding profile not found: ${payload.profileId}`)
  }

  if (!profile.truncateToDimensions) {
    logger.info('[EmbeddingReapplyProfile] Profile has no truncateToDimensions; nothing to do', {
      profileId: profile.id,
    })
    return
  }

  // The stored vectors are the default profile's: another's size is not theirs.
  if (!(await isDefaultEmbeddingProfile(profile.id))) {
    logger.info('[EmbeddingReapplyProfile] The profile is not the default; vectors left as they are', {
      jobId: job.id,
      profileId: profile.id,
    })
    return
  }

  logger.debug('[EmbeddingReapplyProfile] Handing the rewrite to the parent', {
    jobId: job.id,
    profileId: profile.id,
    targetDimensions: profile.truncateToDimensions,
  })
  const result = await requestEmbeddingProfileReapply({ profileId: profile.id })

  logger.info(
    result.stopped
      ? '[EmbeddingReapplyProfile] Stopped: the default embedding profile was changed'
      : '[EmbeddingReapplyProfile] Completed', {
    jobId: job.id,
    profileId: profile.id,
    targetDimensions: result.targetDimensions,
    totalTruncated: result.totalTruncated,
    durationMs: result.durationMs,
    backupPath: result.backupPath,
    mountBackupPath: result.mountBackupPath,
    perTable: result.perTable,
  })
}
