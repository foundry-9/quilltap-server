/**
 * Ask again for the vectors of document chunks that have none.
 *
 * A chunk is left without a vector when its job used up its attempts (the
 * provider was down), when its job was lost, or when the server stopped between
 * the chunk and its job. The pass that follows a write to its store takes it up;
 * a store nobody writes to has no such pass. This one goes through every store
 * that is switched on and not being converted, at start-up (`requeue-unembedded-chunks`,
 * behind the scans, which only make the chunks), after the scans that follow a
 * restore, and in the daily maintenance.
 *
 * Which chunks of a store get a job is decided by the embedding scheduler
 * (`lib/mount-index/embedding-scheduler.ts`), for this pass and for a write
 * alike: not one whose file may not be embedded, that failed for good, or that
 * has a job in hand.
 *
 * **A chunk that was tried before is a matter for this pass alone**, since nobody
 * asked for it. While the provider refuses everything (no credit, a wrong key, a
 * server that is down), asking for all of them again would make thousands of calls
 * at each start and each day. So a pass tries {@link RETRIES_PER_PASS} of them, over
 * all stores together, less the ones that still have a job in hand. The oldest
 * failures go first: one that fails again is then the newest, so every chunk has
 * its turn. When the profile has embedded anything since a chunk failed, that
 * chunk counts as not tried. A chunk whose job was lost has no failure, and is
 * queued at once.
 *
 * A vector of the wrong width is the dimension reconcile's
 * (`reconcile-embedding-dimensions.ts`); this pass looks only at chunks with no
 * vector, and the reindex that one queues leaves them out.
 *
 * Runs in the parent.
 *
 * @module startup/requeue-unembedded-chunks
 */

import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'
import { readEach } from '@/lib/database/repositories/read-each'
import { getErrorMessage } from '@/lib/error-utils'
import { createServiceLogger } from '@/lib/logging/create-logger'
import {
  passOverStoreVectors,
  profileForStoreVectors,
  type StoreVectorCounts,
  type TriedBeforeRule,
  type TriedChunk,
} from '@/lib/mount-index/embedding-scheduler'
import { isDeferredWorkEnding, oweWhileHeld, trackWork } from '@/lib/process/deferred-work'
import { getRepositories } from '@/lib/repositories/factory'
import type { DocMountPoint } from '@/lib/schemas/mount-index.types'
import { forEachRow } from '@/lib/utils/for-each-row'

const logger = createServiceLogger('Startup:RequeueUnembeddedChunks')

/** How many chunks that were tried before one pass tries again. Each costs three calls at most. */
export const RETRIES_PER_PASS = 25

export interface RequeueUnembeddedChunksResult {
  /** Why no store was looked at, if none was. */
  skippedReason: 'no-embedding' | null
  /** The stores that have chunks without a vector, and what became of those. */
  stores: StoreVectorCounts[]
  /** Jobs queued, or in a plan the jobs that would be. */
  queued: number
  /** Chunks that were tried before and wait for a later pass. */
  heldBack: number
  /** Stores that could not be read or gone through. Nothing is known of their chunks. */
  unread: string[]
}

const isOpenForWork = (store: DocMountPoint): boolean =>
  store.enabled && store.conversionStatus !== 'converting' && store.conversionStatus !== 'deconverting'

/**
 * Go through the stores, and queue what is missing when `act` is true. Without
 * it nothing is written, and the result says what would be queued. Throws when
 * the profile or the list of stores cannot be read.
 *
 * A pass asked for while the instance is locked is kept for the unlock. A lock or a
 * shutdown during one waits for the store it is at and ends it there; the stores
 * it has not reached are in no list, and the next pass takes them.
 */
export async function requeueUnembeddedChunks({ act }: { act: boolean }): Promise<RequeueUnembeddedChunksResult> {
  if (!act) return goThroughStores(false)
  if (oweWhileHeld('requeue of unembedded chunks', () => requeueUnembeddedChunks({ act }))) return emptyResult()
  return goThroughStores(true)
}

const emptyResult = (): RequeueUnembeddedChunksResult =>
  ({ skippedReason: null, stores: [], queued: 0, heldBack: 0, unread: [] })

async function goThroughStores(act: boolean): Promise<RequeueUnembeddedChunksResult> {
  const result = emptyResult()
  const repos = getRepositories()

  const profile = await profileForStoreVectors()
  if (!profile) {
    logger.debug('No embedding is set up; no document chunk is queued')
    return { ...result, skippedReason: 'no-embedding' }
  }
  // Strict: a failed read is not "no stores".
  const listed = await withStrictRepositoryFailures(() => repos.docMountPoints.findEnabledWithUnread())
  result.unread.push(...listed.unread)

  /** The pass over one store by a rule; null when it is not to be gone through, or could not be. */
  const passOver = async (mountPointId: string, rule: TriedBeforeRule) => {
    if (act && isDeferredWorkEnding()) {
      logger.debug('Store left for the next pass: the instance is being locked or shut down', { mountPointId })
      return null
    }
    return trackWork(lookAt(mountPointId, rule))
  }
  const lookAt = async (mountPointId: string, rule: TriedBeforeRule) => {
    try {
      // Again: it may have been switched off or claimed since the list was read.
      const { rows, unread } = await readEach([mountPointId], (id) => repos.docMountPoints.findById(id))
      if (unread.length > 0) throw unread[0].error
      const store = rows.get(mountPointId)
      if (!store || !isOpenForWork(store)) {
        logger.debug('Store passed over: switched off, being converted or gone', { mountPointId })
        return null
      }
      if (await repos.docMountChunks.countUnembeddedByMountPointId(mountPointId) === 0) return null
      return await passOverStoreVectors(mountPointId, profile, rule, { act })
    } catch (error) {
      if (!result.unread.includes(mountPointId)) result.unread.push(mountPointId)
      logger.warn('The chunks of a store could not be looked at', { mountPointId, error: getErrorMessage(error) })
      return null
    }
  }

  // Store by store, so that the event loop has its turn between two counts.
  const triedBefore: Array<TriedChunk & { counts: StoreVectorCounts }> = []
  let triedInQueue = 0
  await forEachRow(listed.stores.map((store) => store.id), async (mountPointId) => {
    const pass = await passOver(mountPointId, { retry: new Set() })
    if (!pass) return
    result.stores.push(pass.counts)
    triedInQueue += pass.triedInQueue
    for (const chunk of pass.heldBack) triedBefore.push({ ...chunk, counts: pass.counts })
  })

  // Which to try again is known only now: the oldest failures of all stores. Two
  // passes at once pick the same ones, and the later finds their jobs in hand.
  const order = (chunk: TriedChunk) => `${chunk.failedAt} ${chunk.id}`
  const again = triedBefore
    .sort((a, b) => (order(a) < order(b) ? -1 : 1))
    .slice(0, Math.max(0, RETRIES_PER_PASS - triedInQueue))
  const retry = new Set(again.map((chunk) => chunk.id))
  await forEachRow(new Set(again.map((chunk) => chunk.counts)), async (counts) => {
    const chosen = again.filter((chunk) => chunk.counts === counts).length
    if (!act) {
      counts.queued += chosen
      counts.heldBack -= chosen
      return
    }
    // The whole store again and not only its chosen chunks: a file may have been closed meanwhile.
    const pass = await passOver(counts.mountPointId, { retry })
    if (!pass) return
    // The rest of the chosen ones could not be queued, or have a job from somebody else by now.
    const rest = Math.max(0, chosen - pass.counts.queued)
    counts.queued += pass.counts.queued
    counts.heldBack -= chosen
    counts[pass.counts.failed > 0 ? 'failed' : 'inQueue'] += rest
  })

  for (const counts of result.stores) {
    result.queued += counts.queued
    result.heldBack += counts.heldBack
    logger.debug('Chunks without a vector looked at', { act, ...counts })
  }
  const summary = {
    act, stores: result.stores.length, queued: result.queued, triedAgain: again.length,
    heldBackAsTriedBefore: result.heldBack, unread: result.unread.length,
  }
  if (act && result.queued + result.heldBack > 0) logger.info('Document chunks without a vector were gone through', summary)
  else logger.debug('Went through the document chunks without a vector', summary)
  return result
}
