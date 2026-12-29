/**
 * `retireMemories` — the one way a memory row is deleted.
 *
 * A memory is named from three link columns on other rows, and its vector is
 * cached in its character's index. A bare row delete leaves all four behind:
 * an orphan vector at rank 1 blinded the gate (bug 200), and a deleted id left
 * in `consolidatedFrom` or `supersededById` overstated a digest and stranded
 * its members (bug 225). Every deletion therefore comes here, and here alone
 * calls `MemoriesRepository.bulkDeleteUnsafe` (a test greps for any other
 * caller). In order, it:
 *
 *   1. resolves the requested ids to rows and, under `keep: 'manual'`, spares
 *      what a policy path must never remove (MANUAL rows, cold rows, a scene
 *      close's memories, and a digest while any of its members survives —
 *      decision 4, bug 201);
 *   2. retires, with its last member, any digest whose `consolidatedFrom` the
 *      retirement would empty (invariant 8) — except under `reason:
 *      'retention'`, whose purpose is to let a digest outlive the cold members
 *      it replaced;
 *   3. scrubs the doomed ids from every row's `relatedMemoryIds` and from
 *      surviving digests' `consolidatedFrom`, and cuts `supersededById` on
 *      surviving members of a doomed digest (they become cap-demoted cold rows
 *      the next consolidation can re-digest) — all as SQL removal deltas
 *      applied against the rows at commit, so two retirements in one job, or
 *      two jobs, compose (bug 234);
 *   4. deletes the rows, evicts their vectors through `memoryIndex.remove`,
 *      and deletes their `embedding_status` rows (#702) — callers never
 *      delete a retired memory's status rows themselves.
 *      The Commonplace files of the digests among them are owed first
 *      (`commonplace-owed.ts`);
 *   5. in the parent, invalidates the holders' frozen archives, tells the job
 *      child to drop its copy of their indexes, publishes `memories` and
 *      refreshes the Commonplace mirror of any digest it removed. In the job
 *      child every row write above buffers and the index is left as it is, and
 *      the dispatcher's commit hook does these effects, and drops the index
 *      caches, after the batch lands.
 *
 * Everything it decides by is read before its first write, and a read that
 * fails throws: "could not read" is never "no living member" or "no link".
 *
 * Idempotent: ids already gone are scrubbed from links and otherwise ignored.
 *
 * @module memory/retire
 */

import { getRepositories } from '@/lib/repositories/factory'
import type { DanglingMemoryLinks, DigestMembersRow } from '@/lib/database/repositories/memories.repository'
import { readStoredIdList } from '@/lib/database/repositories/stored-id-list'
import { rawQuery } from '@/lib/database/manager'
import { chunkArray, SQLITE_VARIABLE_CHUNK_SIZE } from '@/lib/utils/chunk'
import { logger } from '@/lib/logger'
import { MemorySourceEnum, MemoryTierEnum } from '@/lib/schemas/memory.types'
import { publishRealtime } from '@/lib/realtime/bus'
import { memoryIndex } from './index-store'
import { bufferTierMove } from './index-store/memory-index'
import { dropChildMemoryIndex } from './index-store/child-cache'
import { subjectsOfDigests, whileDigestsChange } from './commonplace-owed'
import { policyProtectionOf, type PolicyProtection } from './policy-protection'
import { invalidateFrozenArchive } from './recall/archive'
import { isJobChild } from '@/lib/process/runtime'
import { getErrorMessage } from '@/lib/error-utils'

const log = logger.child({ module: 'memory:retire' })

/** Why rows are being retired — logged, and it decides the digest cascade. */
export type RetireReason =
  /** `DELETE /memories/[id]` — the true purge of one row. */
  | 'item-delete'
  /** A chat's extracted memories wiped (`DELETE /memories?chatId=`, regenerate). */
  | 'chat-wipe'
  /** A deleted message, or a whole swipe group, took its memories with it. */
  | 'message-cascade'
  /** A line re-attributed to another speaker drops what was extracted for the old one. */
  | 'message-reattribution'
  /** A line edited by hand drops what was extracted from its old text, to be extracted again. */
  | 'message-edit'
  /** A swipe re-roll discards the memories of the line it replaces. */
  | 'swipe-regenerate'
  /** A character (and with it every memory it holds) deleted. */
  | 'character-delete'
  /** A character archived: its memories travel in the bundle, not the database. */
  | 'character-archive'
  /** Housekeeping retention: superseded cold rows past `coldRetentionDays`. */
  | 'retention'
  /** The near-duplicate fold removing the rows it folded into a survivor. */
  | 'near-duplicate-fold'
  /** The graph repair retiring a digest every one of whose members is already gone. */
  | 'graph-repair'
  /** A scene close retiring the automatic episodes inside its stretch (its own memories replace them). */
  | 'scene-close'
  /** Removing a scene close retires the memories that close wrote. */
  | 'scene-close-removed'

export interface RetireOptions {
  reason: RetireReason
  /**
   * `'manual'`: spare what a policy path must never remove — MANUAL rows,
   * cold rows, a scene close's memories (the operator confirmed them, and
   * extraction never writes them back), and a digest while any of its members
   * survives. A row whose source or tier cannot be told is spared too: it may
   * be any of these. Omitted, every
   * requested row is retired (the per-row purge, cascades of a whole owner).
   */
  keep?: 'manual'
}

export interface RetireReport {
  requested: number
  /** Rows deleted (in the job child: rows the commit will delete). */
  retired: number
  retiredIds: string[]
  /** Requested rows left in place under `keep: 'manual'`. */
  spared: number
  sparedBy: Record<PolicyProtection | 'scene-close' | 'unreadable', number>
  /** Digests retired because the retirement emptied their `consolidatedFrom`. */
  digestsRetiredWithLastMember: number
  /** Vectors evicted from this process's index (in the job child: 0, since its index follows the commit). */
  vectorsRemoved: number
  /** `embedding_status` rows deleted (in the job child: the ids asked for, since the delete buffers). */
  statusRowsRemoved: number
  /** For the log (in the job child: 0, since the scrub buffers). The scrub itself warns when it is large. */
  neighboursTouched: number
  digestLinksScrubbed: number
  charactersAffected: number
}

/** The columns retirement reads of each row. */
interface RetireRow {
  id: string
  characterId: string
  source: string | null
  tier: string | null
  aboutCharacterId: string | null
  consolidatedFrom: string | null
  supersededById: string | null
  /** 1 for a keystone (SQLite boolean). */
  keystone: number | null
  sceneCloseId: string | null
}

/** A digest that retires with its last member may itself be a member; bounded. */
const MAX_DIGEST_CASCADE_PASSES = 3

function emptyReport(requested: number): RetireReport {
  return {
    requested,
    retired: 0,
    retiredIds: [],
    spared: 0,
    sparedBy: { keystone: 0, manual: 0, digest: 0, cold: 0, 'scene-close': 0, unreadable: 0 },
    digestsRetiredWithLastMember: 0,
    vectorsRemoved: 0,
    statusRowsRemoved: 0,
    neighboursTouched: 0,
    digestLinksScrubbed: 0,
    charactersAffected: 0,
  }
}

async function resolveRows(ids: readonly string[]): Promise<RetireRow[]> {
  const rows: RetireRow[] = []
  for (const chunk of chunkArray([...ids], SQLITE_VARIABLE_CHUNK_SIZE)) {
    rows.push(
      ...(await rawQuery<RetireRow[]>(
        `SELECT id, characterId, source, tier, aboutCharacterId, consolidatedFrom, supersededById, keystone, sceneCloseId
           FROM memories WHERE id IN (${chunk.map(() => '?').join(',')})`,
        chunk,
      )),
    )
  }
  return rows
}

/** A digest as the digest lookups return it; a null `consolidatedFrom` could not be read. */
type DigestRef = DigestMembersRow

/**
 * The one rule for "this digest is still alive": some member listed in its
 * `consolidatedFrom`, outside the doomed set, exists and still names it
 * (`supersededById`). A member promoted back to hot or re-consolidated
 * elsewhere no longer speaks for it. Both `keep: 'manual'` and the
 * last-member cascade ask this. Returns the ids of the living digests.
 *
 * The members are read raw ({@link resolveRows}): one whose row does not
 * validate still speaks for its digest, and a failed read throws. A digest
 * whose own list does not parse is taken for living, since what it stands for
 * is not known; deleting it by itself still removes it.
 */
async function digestsWithLivingMember(
  digests: readonly DigestRef[],
  doomed: ReadonlySet<string>,
): Promise<Set<string>> {
  const alive = new Set<string>()
  if (digests.length === 0) return alive
  for (const digest of digests) if (!digest.consolidatedFrom) alive.add(digest.id)
  if (alive.size > 0) {
    log.warn('Digests kept: their stored list of members does not parse', { digestIds: [...alive] })
  }
  const memberIds = [...new Set(digests.flatMap((d) => d.consolidatedFrom ?? []))].filter((id) => !doomed.has(id))
  if (memberIds.length === 0) return alive
  const digestIds = new Set(digests.map((d) => d.id))
  for (const member of await resolveRows(memberIds)) {
    if (member.supersededById && digestIds.has(member.supersededById) && !doomed.has(member.id)) {
      alive.add(member.supersededById)
    }
  }
  return alive
}

/**
 * Under `keep: 'manual'`: split the rows into those to retire and those to
 * spare. A digest is spared only while it has a living member
 * ({@link digestsWithLivingMember}); one whose members are all going (or
 * already gone) goes too.
 */
async function applyKeepManual(
  rows: RetireRow[],
  report: RetireReport,
): Promise<RetireRow[]> {
  const doomed: RetireRow[] = []
  const sparedDigests: RetireRow[] = []
  for (const row of rows) {
    const source = MemorySourceEnum.safeParse(row.source)
    const tier = MemoryTierEnum.safeParse(row.tier ?? 'hot')
    if (!source.success || !tier.success) {
      report.sparedBy.unreadable++
      log.warn('Memory kept: its source or tier cannot be told', { memoryId: row.id, characterId: row.characterId })
      continue
    }
    const protection = policyProtectionOf({ source: source.data, tier: tier.data, keystone: !!row.keystone })
    if (!protection) {
      if (row.sceneCloseId) report.sparedBy['scene-close']++
      else doomed.push(row)
    } else if (protection === 'digest') {
      sparedDigests.push(row)
    } else {
      report.sparedBy[protection]++
    }
  }

  if (sparedDigests.length > 0) {
    const alive = await digestsWithLivingMember(
      sparedDigests.map((d) => ({ id: d.id, characterId: d.characterId, consolidatedFrom: readStoredIdList(d.consolidatedFrom) })),
      new Set(doomed.map((r) => r.id)),
    )
    for (const digest of sparedDigests) {
      if (alive.has(digest.id)) {
        report.sparedBy.digest++
      } else {
        doomed.push(digest)
      }
    }
  }

  report.spared = rows.length - doomed.length
  return doomed
}

/**
 * Digests the retirement would leave with no living member
 * ({@link digestsWithLivingMember}). Repeated, bounded, in case a retired
 * digest was itself a member of another.
 *
 * Also hands back the digests that contain a doomed member, as read against
 * the final doomed set, so the link scrub need not run the same scan again;
 * `null` when the last pass grew the set after reading (the scrub reads it).
 */
async function cascadeEmptiedDigests(
  doomed: Map<string, RetireRow>,
): Promise<{ added: number; containing: DigestRef[] | null }> {
  const repos = getRepositories()
  let added = 0
  let containing: DigestRef[] | null = null
  // A keystone digest is the operator's to delete: it outlives its members.
  const keptKeystones = new Set<string>()
  for (let pass = 0; pass < MAX_DIGEST_CASCADE_PASSES; pass++) {
    const holders = [...new Set([...doomed.values()].map((r) => r.characterId))]
    const digests = await repos.memories.findDigestsContainingMembers(holders, [...doomed.keys()])
    containing = digests
    const candidates = digests.filter((d) => !doomed.has(d.id) && !keptKeystones.has(d.id))
    if (candidates.length === 0) break

    const alive = await digestsWithLivingMember(candidates, new Set(doomed.keys()))
    const emptied = candidates.filter((digest) => !alive.has(digest.id))
    if (emptied.length === 0) break
    let grew = false
    for (const row of await resolveRows(emptied.map((d) => d.id))) {
      if (row.keystone) {
        keptKeystones.add(row.id)
        log.debug('Keystone digest kept though its last member retires', { digestId: row.id, characterId: row.characterId })
        continue
      }
      doomed.set(row.id, row)
      added++
      grew = true
      log.debug('Digest retires with its last member', {
        digestId: row.id,
        characterId: row.characterId,
        members: readStoredIdList(row.consolidatedFrom)?.length ?? null,
      })
    }
    if (!grew) break
    containing = null // the doomed set grew after this read
  }
  return { added, containing }
}

/** The digest bookkeeping that names doomed rows, on either end. */
interface DigestLinks {
  digests: DigestRef[]
  members: Array<{ id: string; characterId: string }>
}

/**
 * Read what {@link scrubDigestLinks} will rewrite. Apart from the scrub so that
 * a failed read stops a retirement before its first write. Scoped to the doomed
 * rows' holders — a digest and its members share one.
 */
async function findDigestLinks(
  doomed: ReadonlySet<string>,
  holderIds: Iterable<string>,
  prefetched: DigestRef[] | null,
): Promise<DigestLinks> {
  const repos = getRepositories()
  const holders = [...new Set(holderIds)]
  const doomedIds = [...doomed]
  return {
    digests: prefetched ?? (await repos.memories.findDigestsContainingMembers(holders, doomedIds)),
    members: await repos.memories.findIdsSupersededByAny(holders, doomedIds),
  }
}

/**
 * Scrub the digest bookkeeping that names doomed rows: drop them from
 * surviving digests' `consolidatedFrom` (a removal delta), and cut
 * `supersededById` on surviving members of a doomed digest through
 * `memoryIndex.setTier` (still cold, no digest). Returns rows rewritten.
 */
async function scrubDigestLinks(doomed: ReadonlySet<string>, { digests, members }: DigestLinks): Promise<number> {
  const repos = getRepositories()
  let touched = 0

  for (const digest of digests) {
    if (doomed.has(digest.id)) continue
    const removed = (digest.consolidatedFrom ?? []).filter((id) => doomed.has(id))
    if (removed.length === 0) continue
    await repos.memories.removeConsolidatedMembers(digest.characterId, digest.id, removed)
    touched++
  }

  const orphanedByCharacter = new Map<string, string[]>()
  for (const member of members) {
    if (doomed.has(member.id)) continue
    const list = orphanedByCharacter.get(member.characterId) ?? []
    list.push(member.id)
    orphanedByCharacter.set(member.characterId, list)
  }
  for (const [characterId, ids] of orphanedByCharacter) {
    if (isJobChild()) await bufferTierMove(characterId, ids, 'cold', { supersededById: null })
    else await memoryIndex.setTier(characterId, ids, 'cold', { supersededById: null })
    touched += ids.length
  }

  log.debug('Scrubbed digest links to retired memories', {
    doomed: doomed.size,
    digestsScanned: digests.length,
    touched,
  })
  return touched
}

/** Holder id → the subject buckets of the digests a retirement removed. */
function digestBucketsOf(rows: Iterable<RetireRow>): Map<string, Set<string>> {
  const buckets = new Map<string, Set<string>>()
  for (const row of rows) {
    for (const subject of subjectsOfDigests([row])) {
      const set = buckets.get(row.characterId) ?? new Set<string>()
      set.add(subject)
      buckets.set(row.characterId, set)
    }
  }
  return buckets
}

/**
 * The parent-side effects of a retirement. In the job child every one of these
 * is the dispatcher's, after the batch commits (the archive and mirror hooks,
 * `topicsForCompletedJob`), so this does nothing there.
 */
async function announceRetirement(characterIds: Iterable<string>, digestRows: Iterable<RetireRow>): Promise<void> {
  if (isJobChild()) {
    log.debug('Retired in the job child; the dispatcher announces after commit')
    return
  }
  for (const characterId of characterIds) {
    invalidateFrozenArchive(characterId)
    // The job child's copy of the index still holds the retired rows.
    dropChildMemoryIndex(characterId)
  }
  publishRealtime('memories')
  const buckets = digestBucketsOf(digestRows)
  if (buckets.size === 0) return
  try {
    const { mirrorCommonplaceForSubjects } = await import('./commonplace-mirror')
    for (const [holderId, subjects] of buckets) {
      const written = await mirrorCommonplaceForSubjects(holderId, subjects)
      log.debug('Refreshed Commonplace mirror after retiring a digest', {
        characterId: holderId,
        subjects: subjects.size,
        written,
      })
    }
  } catch (error) {
    log.warn('Commonplace mirror refresh after retiring a digest failed', {
      error: getErrorMessage(error),
    })
  }
}

/**
 * Retire memory rows: scrub every link that names them, delete them, evict
 * their vectors, and announce it. The only deletion of a memory row.
 */
/**
 * Which rows a retirement takes — the requested rows less what `keep: 'manual'`
 * spares, plus every digest left with no living member (except under
 * `'retention'`). Reads only. Fills the report's spared and cascade counts.
 */
async function planRetirement(
  requestedIds: readonly string[],
  opts: RetireOptions,
  report: RetireReport,
): Promise<{ doomed: Map<string, RetireRow>; prefetchedDigests: DigestRef[] | null }> {
  let rows = await resolveRows(requestedIds)
  if (opts.keep === 'manual') {
    rows = await applyKeepManual(rows, report)
  }
  const doomed = new Map(rows.map((r) => [r.id, r]))
  let prefetchedDigests: DigestRef[] | null = null
  if (opts.reason !== 'retention' && doomed.size > 0) {
    const cascade = await cascadeEmptiedDigests(doomed)
    report.digestsRetiredWithLastMember = cascade.added
    prefetchedDigests = cascade.containing
  }
  return { doomed, prefetchedDigests }
}

/**
 * Delete the retired memories' `embedding_status` rows (#702). They are keyed
 * by entity id, not a foreign key, so nothing cascades. Best effort: the
 * memory rows are already gone, so a failure here must not fail the
 * retirement; the rows it leaves are collected by `pruneEmbeddingStatus` at
 * start-up and in the daily sweep.
 */
async function removeStatusRows(
  repos: ReturnType<typeof getRepositories>,
  characterId: string,
  ids: string[],
): Promise<number> {
  try {
    const result: unknown = await repos.embeddingStatus.deleteByEntityIds('MEMORY', ids)
    // The job child buffers the delete and answers nothing: count what was asked.
    return typeof result === 'number' && Number.isFinite(result) ? result : ids.length
  } catch (error) {
    log.warn('Could not delete retired memories\' embedding status rows; the prune will collect them', {
      characterId,
      count: ids.length,
      error: getErrorMessage(error),
    })
    return 0
  }
}

export async function retireMemories(ids: readonly string[], opts: RetireOptions): Promise<RetireReport> {
  const requestedIds = [...new Set(ids)]
  const report = emptyReport(requestedIds.length)
  if (requestedIds.length === 0) return report

  const startedAt = Date.now()
  const repos = getRepositories()

  const { doomed, prefetchedDigests } = await planRetirement(requestedIds, opts, report)

  const idsByCharacter = new Map<string, string[]>()
  for (const row of doomed.values()) {
    const list = idsByCharacter.get(row.characterId) ?? []
    list.push(row.id)
    idsByCharacter.set(row.characterId, list)
  }
  const doomedIds = new Set(doomed.keys())
  // The last read; everything below writes.
  const digestLinks = doomed.size > 0
    ? await findDigestLinks(doomedIds, idsByCharacter.keys(), prefetchedDigests)
    : null

  // The neighbour scrub is one SQL removal delta across every holder (bug
  // 234). With nothing kept back it takes every requested id, found or
  // already gone, so a stale id leaves its neighbours too; a spared row's id
  // must stay linked.
  const scrubIds = opts.keep === 'manual'
    ? [...doomed.keys()]
    : [...new Set([...requestedIds, ...doomed.keys()])]
  if (scrubIds.length > 0) {
    report.neighboursTouched = (await repos.memories.removeRelatedMemoryIdsEverywhere(scrubIds)) ?? 0
  }

  if (!digestLinks) {
    log.debug('Nothing to retire', { reason: opts.reason, requested: report.requested, spared: report.spared })
    return report
  }

  report.charactersAffected = idsByCharacter.size
  report.digestLinksScrubbed = await scrubDigestLinks(doomedIds, digestLinks)

  // In the job child the delete buffers and returns nothing; the ids were
  // resolved against the database just above, so their count is what the
  // commit removes.
  await whileDigestsChange(async (owe) => {
    for (const [holderId, subjects] of digestBucketsOf(doomed.values())) owe(holderId, subjects)
    for (const [characterId, characterIds] of idsByCharacter) {
      const result: unknown = await repos.memories.bulkDeleteUnsafe(characterId, characterIds)
      report.retired += typeof result === 'number' && Number.isFinite(result) ? result : characterIds.length
      // The child's index follows the rows once the batch has landed.
      if (!isJobChild()) report.vectorsRemoved += await memoryIndex.remove(characterId, characterIds)
      report.statusRowsRemoved += await removeStatusRows(repos, characterId, characterIds)
    }
  })
  report.retiredIds = [...doomed.keys()]

  const logFields = {
    reason: opts.reason,
    keep: opts.keep ?? null,
    requested: report.requested,
    retired: report.retired,
    spared: report.spared,
    sparedBy: report.sparedBy,
    digestsRetiredWithLastMember: report.digestsRetiredWithLastMember,
    vectorsRemoved: report.vectorsRemoved,
    statusRowsRemoved: report.statusRowsRemoved,
    neighboursTouched: report.neighboursTouched,
    digestLinksScrubbed: report.digestLinksScrubbed,
    charactersAffected: report.charactersAffected,
    durationMs: Date.now() - startedAt,
  }
  log.debug('Retired memories', logFields)

  if (report.retired > 0) {
    await announceRetirement(idsByCharacter.keys(), doomed.values())
  }
  return report
}

/** {@link scrubDanglingMemoryLinks}: rows rewritten per link column. */
export interface DanglingScrubReport {
  relatedRowsTouched: number
  digestsTouched: number
  /** Digests every one of whose members was already gone, retired rather than left empty (invariant 8). */
  digestsRetired: number
  membersCut: number
  charactersAffected: number
}

/**
 * Scrub links that name rows already gone — the graph repair
 * (`lib/memory/repair.ts`). A retirement scrubs as it deletes; this is for
 * links a deletion from before the chokepoint (or a hand edit, an import, a
 * crash mid-write) left behind. Only the rows `links` names are written, so a
 * repair scoped to one holder touches that holder's rows alone, and exactly
 * the holders written are announced:
 *
 * - each row loses its dangling `relatedMemoryIds` entries (a removal delta);
 * - a digest loses its missing members — unless every member is missing, in
 *   which case it is retired through {@link retireMemories}, as a digest is
 *   whenever its last member goes (invariant 8);
 * - a member whose digest is gone keeps its tier and loses its
 *   `supersededById` (through `memoryIndex.setTier`), so consolidation may
 *   fold it again.
 */
export async function scrubDanglingMemoryLinks(links: DanglingMemoryLinks): Promise<DanglingScrubReport> {
  const repos = getRepositories()
  const report: DanglingScrubReport = { relatedRowsTouched: 0, digestsTouched: 0, digestsRetired: 0, membersCut: 0, charactersAffected: 0 }
  const characters = new Set<string>()

  const relatedByRow = new Map<string, { characterId: string; targets: Set<string> }>()
  for (const l of links.related) {
    const entry = relatedByRow.get(l.id) ?? { characterId: l.characterId, targets: new Set<string>() }
    entry.targets.add(l.target)
    relatedByRow.set(l.id, entry)
  }
  for (const [memoryId, { characterId, targets }] of relatedByRow) {
    await repos.memories.removeRelatedMemoryIds(characterId, memoryId, [...targets])
    report.relatedRowsTouched++
    characters.add(characterId)
  }

  const membersByDigest = new Map<string, { characterId: string; targets: Set<string>; dangling: number; memberCount: number }>()
  for (const l of links.consolidatedFrom) {
    const entry = membersByDigest.get(l.id) ?? { characterId: l.characterId, targets: new Set<string>(), dangling: 0, memberCount: l.memberCount }
    entry.targets.add(l.target)
    entry.dangling++
    membersByDigest.set(l.id, entry)
  }
  const emptied = [...membersByDigest].filter(([, d]) => d.dangling >= d.memberCount).map(([id]) => id)
  if (emptied.length > 0) {
    const retired = await retireMemories(emptied, { reason: 'graph-repair' })
    report.digestsRetired = retired.retired
  }
  for (const [digestId, { characterId, targets, dangling, memberCount }] of membersByDigest) {
    if (dangling >= memberCount) continue
    await repos.memories.removeConsolidatedMembers(characterId, digestId, [...targets])
    report.digestsTouched++
    characters.add(characterId)
  }

  const membersByHolderTier = new Map<string, { characterId: string; tier: DanglingMemoryLinks['supersededBy'][number]['tier']; ids: string[] }>()
  for (const l of links.supersededBy) {
    const key = `${l.characterId}:${l.tier}`
    const entry = membersByHolderTier.get(key) ?? { characterId: l.characterId, tier: l.tier, ids: [] }
    entry.ids.push(l.id)
    membersByHolderTier.set(key, entry)
  }
  for (const { characterId, tier, ids } of membersByHolderTier.values()) {
    await memoryIndex.setTier(characterId, ids, tier, { supersededById: null })
    report.membersCut += ids.length
    characters.add(characterId)
  }

  report.charactersAffected = characters.size
  log.debug('Scrubbed dangling memory links', { ...report })
  // The retirement above announced its own holders.
  if (characters.size > 0) await announceRetirement(characters, [])
  return report
}

/**
 * The chat's memories a wipe asks for: all it sourced, less the ones the caller
 * keeps, read raw, so one whose row does not validate goes too. A failed read
 * throws: "nothing to wipe" would be reported as done, and a regenerate would
 * write every memory again beside the old one.
 */
async function chatWipeIds(chatId: string, keepIds: readonly string[]): Promise<string[]> {
  const keep = new Set(keepIds)
  const memories = await getRepositories().memories.findStoredRowsByChatId(chatId)
  return memories.map((m) => m.id).filter((id) => !keep.has(id))
}

/**
 * Wipe what extraction wrote for a chat (`DELETE /memories?chatId=`,
 * `MEMORY_REGENERATE_CHAT`): every memory the chat sourced, under `keep:
 * 'manual'` — a regenerate never destroys a hand-written row, a cold row, a
 * scene close's memory, or a digest that still has a member (bug 201,
 * decision 4). The per-row delete remains the way to purge any of them.
 *
 * `keepIds`: rows the caller's rebuild would not write again
 * (`planMemoryRebuild`), left in place. Without them, as when a person asks
 * for the deletion alone, the wipe takes every holder's rows, seated or not.
 */
export async function retireChatMemories(chatId: string, options: { keepIds?: readonly string[] } = {}): Promise<RetireReport> {
  const ids = await chatWipeIds(chatId, options.keepIds ?? [])
  const report = await retireMemories(ids, { reason: 'chat-wipe', keep: 'manual' })
  if (report.spared > 0) {
    log.info('Chat wipe spared manual, cold, scene-close, digest and unreadable rows', {
      chatId,
      spared: report.spared,
      sparedBy: report.sparedBy,
    })
  }
  log.debug('Wiped a chat\'s extracted memories', {
    chatId,
    retired: report.retired,
    spared: report.spared,
    kept: options.keepIds?.length ?? 0,
  })
  return report
}

/**
 * The ids a chat wipe ({@link retireChatMemories}) would retire, without
 * retiring anything: the extraction dry run searches past them, so it decides
 * as a regenerate would on a wiped book.
 */
export async function previewChatWipe(chatId: string, options: { keepIds?: readonly string[] } = {}): Promise<Set<string>> {
  const ids = await chatWipeIds(chatId, options.keepIds ?? [])
  if (ids.length === 0) return new Set()
  const { doomed } = await planRetirement(ids, { reason: 'chat-wipe', keep: 'manual' }, emptyReport(ids.length))
  log.debug('Previewed a chat wipe', { chatId, rows: ids.length, wouldRetire: doomed.size })
  return new Set(doomed.keys())
}
