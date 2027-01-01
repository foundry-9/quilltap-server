/**
 * `storeMemoryVector`: the vector of a memory that was read, embedded and only
 * then written (an embedding job, the backfill).
 *
 * The provider call lies between the read and the write, so the write is
 * conditional: it lands only while the memory still holds the text the vector
 * was made from (#907), and the answer says whether it did. A caller marks the
 * memory as embedded only on a yes. After a no the memory is gone, or whoever
 * changed its text sees to the vector of the new one.
 *
 * Parent only. From the job child it is one call to the parent
 * (`storeMemoryVector`), which commits at once: the vector stays true to its
 * text whatever becomes of the job, and a retry writes it again.
 *
 * Import this module by its own path; the `index-store` barrel does not
 * re-export it.
 *
 * @module memory/index-store/store-vector
 */

import { withConnectionTurn } from '@/lib/database/connection-turn'
import { logger } from '@/lib/logger'
import { isJobChild } from '@/lib/process/runtime'
import { callParent } from '@/lib/process/parent-call'
import { dropChildMemoryIndex } from './child-cache'
import { memoryIndex } from './memory-index'

const log = logger.child({ module: 'memory:index-store:store-vector' })

/** What the child sends for one vector. Structured-clone safe. */
export interface StoreMemoryVectorRequest {
  characterId: string
  memoryId: string
  embedding: Float32Array
  /** `embeddedMemoryHash` of the row the vector was made from. */
  expectedTextHash: string
}

/** Write the vector if the memory still holds its text. Answers whether it landed; a failed write throws. */
export async function storeMemoryVectorOnHost(request: StoreMemoryVectorRequest): Promise<boolean> {
  if (isJobChild()) throw new Error('storeMemoryVectorOnHost runs in the parent; the job child asks for it through callParent')
  const { characterId, memoryId, embedding, expectedTextHash } = request
  // A turn of its own: inside another job's batch it would be undone with it,
  // after the caller was told that it had landed. No tier is stated, so the
  // cache takes the row's as it is now.
  const [row] = await withConnectionTurn('main', 'store a memory vector', () =>
    memoryIndex.upsert(characterId, [{ id: memoryId, embedding, madeFrom: expectedTextHash }]))
  const stored = Boolean(row)
  if (stored) dropChildMemoryIndex(characterId)
  log.debug('Stored the vector of a memory', { characterId, memoryId, stored, dimensions: embedding.length })
  return stored
}

/** {@link storeMemoryVectorOnHost} from either process. */
export async function storeMemoryVector(request: StoreMemoryVectorRequest): Promise<boolean> {
  return isJobChild() ? callParent<boolean>('storeMemoryVector', request) : storeMemoryVectorOnHost(request)
}
