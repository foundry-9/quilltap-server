/**
 * The job child's copy of a character's frozen memory archives.
 *
 * The parent and the job child each keep the archives of the turns they run
 * (`./archive.ts`); an autonomous room's turns run in the child.
 * `invalidateFrozenArchive` drops the copy of the process it runs in and calls
 * {@link dropChildFrozenArchive}, so that a room does not go on with a memory
 * that was deleted or edited in the parent.
 *
 * `lib/memory/` may not import the job host, so the job dispatcher registers
 * the listener that carries the message
 * ({@link setFrozenArchiveChildListener}), as it does for the memory index
 * (`../index-store/child-cache.ts`). The child registers none, so a drop it is
 * sent goes no further.
 *
 * @module memory/recall/child-archive
 */

import { logger } from '@/lib/logger'
import { processSingleton } from '@/lib/utils/process-singleton'
import { getErrorMessage } from '@/lib/error-utils'

/** Hears the id of each character whose archives the job child must drop. */
export type FrozenArchiveChildListener = (characterId: string) => void

const state = processSingleton<{ listener: FrozenArchiveChildListener | null }>(
  'memory.childArchiveListener',
  () => ({ listener: null }),
)

/** Register the one listener, or clear it with null. The job dispatcher registers at start-up. */
export function setFrozenArchiveChildListener(listener: FrozenArchiveChildListener | null): void {
  state.listener = listener
  logger.debug('[FrozenArchive] Job child listener set', { registered: listener !== null })
}

/**
 * Tell the job child to drop a character's archives. Only
 * `invalidateFrozenArchive` calls it. Best effort: with no listener (the job
 * child, or before the dispatcher starts) it does nothing, and it never throws.
 */
export function dropChildFrozenArchive(characterId: string): void {
  const listener = state.listener
  if (!listener) return
  try {
    listener(characterId)
    logger.debug('[FrozenArchive] Told the job child to drop its archives', { characterId })
  } catch (error) {
    // The change has already landed; a listener that cannot pass the message
    // on must not turn it into a failure.
    logger.warn('[FrozenArchive] Could not tell the job child to drop its archives', {
      characterId,
      error: getErrorMessage(error),
    })
  }
}
