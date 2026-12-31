/**
 * The Commonplace mirror, written from committed rows (bug 208).
 *
 * After consolidation, each touched subject bucket's hot digests are mirrored
 * into the holder's vault (`Commonplace/<Subject>.md`, `Commonplace/Self.md`),
 * where the extractor's canon loaders read them back as established fact. That
 * makes the mirror an effect that must never run ahead of the digests it
 * describes: a file written before the batch commits, from a batch that then
 * fails, hands the extractor phantom canon.
 *
 * So the mirror is built here from the database, never from a plan:
 *
 *   - **Job runs** (the forked child): the child writes no vault files and
 *     buffers no digest. Its consolidation plan is applied in the parent over
 *     host-RPC (`applyConsolidation`), where the rows are committed at once, and
 *     the dispatcher calls {@link mirrorCommonplaceForRows} with the rows as
 *     they then stand.
 *   - **In-process runs** (the parent): `runMaintenance` commits as it goes,
 *     then calls {@link mirrorCommonplaceForSubjects} itself in its `mirror`
 *     phase.
 *   - **Digest deletes**, buffered or not, refresh their buckets too
 *     ({@link mirrorCommonplaceForDeletedDigests}).
 *   - **At start-up**, the files still owed are written, and once per instance
 *     every bucket (`lib/startup/rewrite-commonplace-mirrors.ts`).
 *
 * Whoever changes a digest records first that its file is owed
 * (`commonplace-owed.ts`); a round here that failed at nothing settles it.
 *
 * An empty bucket's file is removed, so the digests are read strictly: a bucket
 * that cannot be read keeps its file and is counted as failed (#969).
 *
 * Parent-only. Called in the job child it does nothing and says so.
 *
 * @module memory/commonplace-mirror
 */

import { getRepositories } from '@/lib/repositories/factory'
import { logger } from '@/lib/logger'
import type { Character, Memory } from '@/lib/schemas/types'
import {
  writeCommonplaceDigestsToVault,
  type CommonplaceMirrorFile,
} from '@/lib/file-storage/commonplace-digest-vault-bridge'
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'
import { startCommonplaceRound, subjectsOfDigests } from './commonplace-owed'
import { isJobChild } from '@/lib/process/runtime'
import { getErrorMessage } from '@/lib/error-utils'
import { createKeyedLock } from '@/lib/utils/keyed-lock'

const log = logger.child({ module: 'memory:commonplace-mirror' })

/**
 * One round at a time for a holder, from its reading of the digests on: a longer
 * one that read a digest before it was edited must not write its file last. A
 * round that waits is made, and reads the digests as they are by then.
 */
const oneRoundPerHolder = createKeyedLock('commonplace-mirror.holder')

/**
 * Most digests read per bucket. The renderer ranks by `reinforcedImportance`
 * and trims to a ~1,500-token body, which a few dozen digests already fill;
 * the repository returns them best first.
 */
export const COMMONPLACE_MIRROR_DIGESTS_PER_BUCKET = 200

/** A buffered write as the dispatcher sees it. */
export interface CommittedMemoryWrite {
  method: string
  args: readonly unknown[]
}

/**
 * Mirror every subject bucket among `rows` that holds a digest: the refresh
 * after the parent applied a job's consolidation plan. `rows` are the rows the
 * plan touched, read back after they were written. Never throws. Returns the
 * number of files written.
 */
export async function mirrorCommonplaceForRows(
  holderCharacterId: string,
  rows: readonly Pick<Memory, 'source' | 'aboutCharacterId'>[],
): Promise<number> {
  const subjects = subjectsOfDigests(rows)
  if (subjects.size === 0) {
    log.debug('Consolidation touched no mirrored bucket', { characterId: holderCharacterId, rows: rows.length })
    return 0
  }
  return mirrorCommonplaceForSubjects(holderCharacterId, subjects)
}

/**
 * Rewrite the holder's Commonplace files for the given subjects from the hot
 * digests the database holds now. Returns the number of files written. Never
 * throws — the digests are the record; the mirror is their echo.
 */
export async function mirrorCommonplaceForSubjects(
  holderCharacterId: string,
  subjectCharacterIds: Iterable<string>,
  updatedAt: string = new Date().toISOString(),
): Promise<number> {
  return (await rewriteCommonplaceMirror(holderCharacterId, subjectCharacterIds, updatedAt)).written
}

/**
 * {@link mirrorCommonplaceForSubjects}, also saying how many buckets could not
 * be read, written or removed, and how many wait because the vault is switched
 * off or being converted. When there are any of either, the files are owed, and the
 * next start tries again; otherwise they are owed no more.
 */
export async function rewriteCommonplaceMirror(
  holderCharacterId: string,
  subjectCharacterIds: Iterable<string>,
  updatedAt: string = new Date().toISOString(),
): Promise<{ written: number; failed: number; waiting: number }> {
  const subjects = Array.from(new Set(subjectCharacterIds))
  if (subjects.length === 0) return { written: 0, failed: 0, waiting: 0 }
  if (isJobChild()) {
    log.debug('Commonplace mirror is parent-only; the parent writes it', {
      characterId: holderCharacterId,
      subjects: subjects.length,
    })
    return { written: 0, failed: 0, waiting: 0 }
  }

  return oneRoundPerHolder(holderCharacterId, async () => {
    const round = startCommonplaceRound(holderCharacterId, subjects)
    const result = await writeBuckets(holderCharacterId, subjects, updatedAt)
    try {
      round.end(result.failed + result.waiting)
    } catch (error) {
      // A list that still names them costs the next start a second look.
      log.warn('The list of owed Commonplace files could not be brought up to date', {
        characterId: holderCharacterId,
        failed: result.failed,
        error: getErrorMessage(error),
      })
    }
    return result
  })
}

async function writeBuckets(
  holderCharacterId: string,
  subjects: readonly string[],
  updatedAt: string,
): Promise<{ written: number; failed: number; waiting: number }> {
  const nothing = { written: 0, failed: 0, waiting: 0 }
  try {
    const repos = getRepositories()
    // Strict: a holder or a subject that could not be read is not one that is gone.
    const readRow = (id: string) => withStrictRepositoryFailures(() => repos.characters.findByIdRaw(id))
    const holder = await readRow(holderCharacterId)
    if (!holder) {
      log.debug('Commonplace mirror skipped: holder not found', { characterId: holderCharacterId })
      return nothing
    }

    const files: CommonplaceMirrorFile[] = []
    let failedReads = 0
    for (const subjectId of subjects) {
      const isSelf = subjectId === holderCharacterId
      let subjectName = holder.name
      if (!isSelf) {
        let subject: Pick<Character, 'name'> | null = null
        try {
          subject = await repos.characters.findById(subjectId)
        } catch {
          subject = null
        }
        if (!subject) {
          try {
            subject = await readRow(subjectId)
          } catch (error) {
            failedReads++
            log.warn('Commonplace mirror could not read the subject of a bucket; its file is left as it is', {
              characterId: holderCharacterId,
              subjectId,
              error: getErrorMessage(error),
            })
            continue
          }
        }
        if (!subject) {
          log.debug('Commonplace mirror skips a bucket whose subject no longer exists', {
            characterId: holderCharacterId,
            subjectId,
          })
          continue
        }
        subjectName = subject.name
      }

      let digests: Memory[]
      try {
        digests = await repos.memories.findHotDigests(
          holderCharacterId,
          isSelf ? 'self' : subjectId,
          COMMONPLACE_MIRROR_DIGESTS_PER_BUCKET,
          { strict: true },
        )
      } catch (error) {
        failedReads++
        log.warn('Commonplace mirror could not read a bucket; its file is left as it is', {
          characterId: holderCharacterId,
          subjectId,
          error: getErrorMessage(error),
        })
        continue
      }
      files.push({
        subjectCharacterId: subjectId,
        subjectName,
        isSelf,
        digests: digests.map((d) => ({
          content: d.content,
          kind: d.kind ?? 'semantic',
          occurredAt: d.occurredAt ?? null,
          reinforcedImportance: d.reinforcedImportance ?? d.importance,
        })),
      })
    }
    if (files.length === 0) return { ...nothing, failed: failedReads }

    const result = await writeCommonplaceDigestsToVault({ holderCharacterId, files, updatedAt })
    log.debug('Commonplace mirror written from committed digests', {
      characterId: holderCharacterId,
      buckets: files.length,
      written: result.written,
      unchanged: result.unchanged,
      skipped: result.skipped,
      skippedReason: result.skippedReason,
      failedReads,
    })
    return {
      written: result.written,
      failed: (result.failed ?? 0) + failedReads,
      waiting: result.skippedReason === 'vault-shut' ? files.length : 0,
    }
  } catch (error) {
    log.warn('Commonplace mirror failed (the digests are committed regardless)', {
      characterId: holderCharacterId,
      error: getErrorMessage(error),
    })
    return { ...nothing, failed: subjects.length }
  }
}

/** The buffered memories writes that delete rows, and where each names its ids. */
const MEMORY_DELETE_WRITES: Readonly<Record<string, (args: readonly unknown[]) => unknown[]>> = {
  // `retireMemories` is the only deleter, and this is its only delete.
  'memories.bulkDeleteUnsafe': (args) => (Array.isArray(args[1]) ? args[1] : []),
}

/** Every memory id a write batch deletes. Pure. */
export function memoryIdsDeletedByWrites(writes: readonly CommittedMemoryWrite[]): string[] {
  const ids = new Set<string>()
  for (const write of writes) {
    const pick = MEMORY_DELETE_WRITES[write.method]
    if (!pick) continue
    for (const id of pick(write.args ?? [])) {
      if (typeof id === 'string' && id) ids.add(id)
    }
  }
  return Array.from(ids)
}

/**
 * The holders and subject buckets of the digests a write batch is about to
 * delete. Must run **before** the batch commits — a deleted row cannot be
 * read afterwards. Any job type counts: a digest deleted by a chat wipe or a
 * retention sweep leaves its bucket's mirror as stale as one revised by
 * consolidation.
 *
 * @throws when the rows cannot be read. The batch is not committed then: which
 *   files it would leave out of date could not be found afterwards.
 */
export async function digestBucketsDeletedByWrites(
  writes: readonly CommittedMemoryWrite[],
): Promise<Map<string, Set<string>>> {
  const buckets = new Map<string, Set<string>>()
  const ids = memoryIdsDeletedByWrites(writes)
  if (ids.length === 0) return buckets
  const rows = await withStrictRepositoryFailures(() => getRepositories().memories.findDigestSubjectsByIds(ids))
  for (const row of rows) {
    if (!row.characterId || !row.aboutCharacterId) continue // the no-subject bucket has no mirror
    const set = buckets.get(row.characterId) ?? new Set<string>()
    set.add(row.aboutCharacterId)
    buckets.set(row.characterId, set)
  }
  log.debug('Resolved digest buckets a batch deletes', { deletedIds: ids.length, digests: rows.length })
  return buckets
}

/**
 * Dispatcher commit hook for digest deletes: once the batch that deleted them
 * has committed, rewrite each bucket's mirror from what remains (see
 * {@link digestBucketsDeletedByWrites}, which the dispatcher calls before
 * commit). Never throws.
 */
export async function mirrorCommonplaceForDeletedDigests(
  buckets: ReadonlyMap<string, ReadonlySet<string>>,
): Promise<void> {
  if (buckets.size === 0) return
  const updatedAt = new Date().toISOString()
  for (const [holderId, subjects] of buckets) {
    await mirrorCommonplaceForSubjects(holderId, subjects, updatedAt)
  }
  log.debug('Commonplace mirror refreshed after a committed digest delete', { holders: buckets.size })
}
