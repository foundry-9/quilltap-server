/**
 * The `Commonplace/` files that are owed.
 *
 * A file says what a holder's digests about one subject say. A change to such a
 * digest is committed first and the file is written after, so a write that
 * fails, or a server that stops between the two, leaves a file that states what
 * is no longer so, and nothing later would touch it. So the rule is: **from
 * before the change is committed until the file is written, the file is on the
 * list of owed ones**, `commonplace_files_owed_v1` in `instance_settings`. Every
 * start writes what is on it (`lib/startup/rewrite-commonplace-mirrors.ts`).
 *
 * The door is {@link whileDigestsChange}: whoever changes a digest does it in
 * there, and calls `owe` before the first write. Whoever then writes the files
 * (`commonplace-mirror.ts`, through {@link startCommonplaceRound}) takes them
 * off the list. `commonplace-files-owed.test.ts` fails on a write to memory
 * rows that goes around this.
 *
 * The list names buckets, and is no marker for "write all of them again":
 * no digest leads to the file of a digest that was deleted or moved away.
 *
 * Parent only. The job child's deletes are owed by the dispatcher that applies
 * them; its other changes to digests are made in the parent over host-RPC.
 *
 * @module memory/commonplace-owed
 */

import { logger } from '@/lib/logger'
import { INSTANCE_SETTING_KEYS } from '@/lib/instance-settings/keys'
import { readInstanceSettingTextSync, writeInstanceSettingTextSync } from '@/lib/instance-settings/raw-sync'
import { isJobChild } from '@/lib/process/runtime'
import { processSingleton } from '@/lib/utils/process-singleton'

const log = logger.child({ module: 'memory:commonplace-owed' })

/** The setting's key in `instance_settings`. */
export const COMMONPLACE_FILES_OWED = 'commonplace_files_owed_v1'

/** A holder and a subject: one file. */
type Bucket = readonly [holderId: string, subjectId: string]

const keyOf = ([holderId, subjectId]: Bucket): string => `${holderId}\n${subjectId}`

/** Who is changing which bucket now, and when each was last changed, counted in `clock`. */
const state = processSingleton('memory.commonplaceOwed', () => ({
  clock: 0,
  changing: new Map<string, number>(),
  changedAt: new Map<string, number>(),
}))

function readList(): Bucket[] {
  const text = readInstanceSettingTextSync(COMMONPLACE_FILES_OWED)
  if (text === null) return []
  try {
    return INSTANCE_SETTING_KEYS[COMMONPLACE_FILES_OWED].schema.parse(JSON.parse(text)) as Bucket[]
  } catch {
    log.warn('The list of owed Commonplace files is not a list; it is started again')
    return []
  }
}

/** Put buckets on the list. One that is there already costs no write. */
function addToList(buckets: readonly Bucket[]): void {
  const list = readList()
  const there = new Set(list.map(keyOf))
  const added = buckets.filter((bucket) => !there.has(keyOf(bucket)) && there.add(keyOf(bucket)))
  if (added.length === 0) return
  const written = writeInstanceSettingTextSync(COMMONPLACE_FILES_OWED, JSON.stringify([...list, ...added]))
  log.debug('Commonplace files are owed', { added: added.length, owed: list.length + added.length, written })
}

/** The subjects whose file states one of `rows`: a digest without a subject is in no file. */
export function subjectsOfDigests(rows: Iterable<{ source?: string | null; aboutCharacterId?: string | null }>): Set<string> {
  const subjects = new Set<string>()
  for (const row of rows) if (row.source === 'CONSOLIDATED' && row.aboutCharacterId) subjects.add(row.aboutCharacterId)
  return subjects
}

/**
 * Record, before the first write, that a holder's files about these subjects
 * are owed. No subject is no file, and records nothing.
 *
 * @throws when it cannot be recorded; then nothing may be changed.
 */
export type OweCommonplaceFiles = (holderId: string, subjectIds: Iterable<string>) => void

/**
 * Change digests. The files owed in `work` stay owed until a round of writing
 * that began after `work` has ended succeeds: one that began before may have
 * read the digests as they were. Writing them is the caller's next step.
 */
export async function whileDigestsChange<T>(work: (owe: OweCommonplaceFiles) => Promise<T>): Promise<T> {
  const held = new Set<string>()
  const owe: OweCommonplaceFiles = (holderId, subjectIds) => {
    const buckets = Array.from(new Set(subjectIds), (subjectId): Bucket => [holderId, subjectId])
    // The job child buffers its writes; see the module's comment.
    if (buckets.length === 0 || isJobChild()) return
    addToList(buckets)
    for (const key of buckets.map(keyOf)) {
      if (held.has(key)) continue
      held.add(key)
      state.changing.set(key, (state.changing.get(key) ?? 0) + 1)
    }
  }
  try {
    return await work(owe)
  } finally {
    const now = ++state.clock
    for (const key of held) {
      const others = (state.changing.get(key) ?? 1) - 1
      if (others > 0) state.changing.set(key, others)
      else state.changing.delete(key)
      state.changedAt.set(key, now)
    }
  }
}

/**
 * For the writer of the files alone, before it reads the digests, one round at a
 * time for a holder. `end` takes the files off the list when all were written,
 * but for those that somebody changed since or is changing; when one failed, all
 * of them are owed.
 *
 * @throws from `end`, when the list cannot be read or written.
 */
export function startCommonplaceRound(holderId: string, subjectIds: readonly string[]): { end: (failed: number) => void } {
  const began = state.clock
  const buckets = subjectIds.map((subjectId): Bucket => [holderId, subjectId])
  return {
    end(failed) {
      if (failed > 0) return addToList(buckets)
      const done = new Set(buckets.map(keyOf).filter((key) => !state.changing.has(key) && (state.changedAt.get(key) ?? 0) <= began))
      const list = readList()
      const left = list.filter((bucket) => !done.has(keyOf(bucket)))
      if (left.length < list.length) {
        writeInstanceSettingTextSync(COMMONPLACE_FILES_OWED, JSON.stringify(left))
        log.debug('Owed Commonplace files were written', { holderId, settled: list.length - left.length, owed: left.length })
      }
      for (const key of done) state.changedAt.delete(key)
    },
  }
}

/** The files that are owed, by holder. */
export function owedCommonplaceFiles(): Map<string, string[]> {
  const byHolder = new Map<string, string[]>()
  for (const [holderId, subjectId] of readList()) byHolder.set(holderId, [...(byHolder.get(holderId) ?? []), subjectId])
  return byHolder
}
