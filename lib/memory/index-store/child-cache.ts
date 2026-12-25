/**
 * The job child's copy of a character's memory index.
 *
 * The parent and the job child each keep a per-character cache of memory
 * vectors and tiers (`memoryIndex`). A write made in the parent updates the
 * parent's copy in place and is invisible to the child's, which would go on
 * ranking an edited memory by its old vector and spending result slots on
 * deleted ones (#910). {@link dropChildMemoryIndex} is how code in
 * `lib/memory/` tells the child to forget its copy, so its next search reads
 * the rows again.
 *
 * `lib/memory/` may not import the job host, so the job dispatcher registers
 * the listener that carries the message
 * ({@link setMemoryIndexChildListener}), as it does for the mount-chunk
 * cache. The child registers none: its own writes are announced by the
 * dispatcher after their batch commits.
 *
 * Import this module by its own path; the `index-store` barrel does not
 * re-export it.
 *
 * @module memory/index-store/child-cache
 */

import { logger } from '@/lib/logger'
import { processSingleton } from '@/lib/utils/process-singleton'
import { getErrorMessage } from '@/lib/error-utils'

/** Hears the id of each character whose index the job child must drop. */
export type MemoryIndexChildListener = (characterId: string) => void

const state = processSingleton<{ listener: MemoryIndexChildListener | null }>(
  'memory.childIndexListener',
  () => ({ listener: null }),
)

/** Register the one listener, or clear it with null. The job dispatcher registers at start-up. */
export function setMemoryIndexChildListener(listener: MemoryIndexChildListener | null): void {
  state.listener = listener
  logger.debug('Memory index: job child listener set', { registered: listener !== null })
}

/**
 * Tell the job child to drop its cached memory index for a character. Call it
 * in the parent, once the write that changed a vector or tier, or removed a
 * row, has landed. Best effort: with no listener (the job child, or before the
 * dispatcher starts) it does nothing, and it never throws.
 */
export function dropChildMemoryIndex(characterId: string): void {
  const listener = state.listener
  if (!listener) return
  try {
    listener(characterId)
    logger.debug('Memory index: told the job child to drop its copy', { characterId })
  } catch (error) {
    // The write has already landed; a listener that cannot pass the message
    // on must not turn it into a failure.
    logger.warn('Memory index: could not tell the job child to drop its copy', {
      characterId,
      error: getErrorMessage(error),
    })
  }
}
