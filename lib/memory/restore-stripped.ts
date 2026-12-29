/**
 * Memories that a wake before 5.1 stripped get their chat, project, subject and
 * dates back, and so does every copy made of the rows while they were stripped:
 * the holder's frozen archive, the open memory lists, and the Commonplace file
 * of each subject a digest has again. The rows are written by
 * `memories.restoreStrippedFields`, which only this module calls. The vector
 * and the memory index hold none of these fields.
 *
 * Parent-only, as its one caller is (`repairWokenMemories`,
 * `lib/characters/archive-service.ts`).
 *
 * @module memory/restore-stripped
 */

import { getRepositories } from '@/lib/repositories/factory'
import { logger } from '@/lib/logger'
import { publishRealtime } from '@/lib/realtime/bus'
import type { Memory } from '@/lib/schemas/types'
import { chunkArray } from '@/lib/utils/chunk'
import { yieldToEventLoop } from '@/lib/utils/sleep'
import { rewriteCommonplaceMirror } from './commonplace-mirror'
import { whileDigestsChange } from './commonplace-owed'
import { invalidateFrozenArchive } from './recall/archive'

const log = logger.child({ module: 'memory:restore-stripped' })

/** Rows to a transaction. */
const ROWS_AT_A_TIME = 500

/**
 * Restore a character's stripped rows from the rows as an archive bundle held
 * them. Answers how many rows changed; when none did, nothing is announced.
 *
 * @throws when the rows cannot be read or written. What was written before that
 *   is announced all the same: a second run finds those rows already right.
 */
export async function restoreStrippedMemories(characterId: string, bundled: readonly Partial<Memory>[]): Promise<number> {
  const repos = getRepositories()
  const digestSubjects = new Set<string>()
  let changed = 0
  try {
    // A second run finds the rows right and names no subject, so the files are
    // owed from the moment the rows are.
    await whileDigestsChange(async (owe) => {
      for (const batch of chunkArray([...bundled], ROWS_AT_A_TIME)) {
        const outcome = await repos.memories.restoreStrippedFields(characterId, batch, (subjects) => owe(characterId, subjects))
        changed += outcome.changed
        for (const subject of outcome.digestSubjects) digestSubjects.add(subject)
        await yieldToEventLoop()
      }
    })
  } finally {
    if (changed > 0) {
      invalidateFrozenArchive(characterId)
      publishRealtime('memories')
      // Never throws. A file that failed stays owed: the next start writes it.
      const { written, failed } = await rewriteCommonplaceMirror(characterId, digestSubjects)
      log.debug('Announced restored memories', { characterId, changed, digestSubjects: digestSubjects.size, written, failed })
    }
  }
  return changed
}
