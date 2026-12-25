/**
 * Hand edits to a memory (the memory editor's `PUT /api/v1/memories/[id]`, and
 * search and replace).
 *
 * A memory row carries derived state beside the text a person edits: its
 * vector, `reinforcedImportance`, the character's frozen archive, the
 * `memories` realtime topic and, for a consolidation digest, the Commonplace
 * mirror in the holder's vault. A raw `updateForCharacter` left all of it
 * describing the row as it was before the edit (bug 203). {@link updateMemory}
 * keeps every piece in step:
 *
 *   - a change to the embedded text (summary or content) embeds the
 *     edited text first and writes text and vector in one row update through
 *     `memoryIndex.upsert` (anchor line included, tier kept); a failed embed
 *     writes nothing; the job child is told to drop its copy of the index;
 *   - a marker of origin in `keywords` (`../origin-keywords.ts`) is kept if the
 *     row has it and refused if it does not, whatever list the edit sends
 *     (#1021);
 *   - an importance change recomputes `reinforcedImportance` from the row's
 *     reinforcement count;
 *   - `relatedMemoryIds` must name existing memories of the same character, and
 *     the link is written on both sides;
 *   - a keystone (inner-circle-recall.md C5) must be hot and stay within
 *     `KEYSTONES_PER_SUBJECT_MAX` per subject — checked when the mark is set
 *     and when a keystone's subject moves;
 *   - the frozen archive is invalidated and `memories` is published;
 *   - a digest's Commonplace mirror bucket(s) are rewritten through
 *     `mirrorCommonplaceForSubjects`, the same writer consolidation uses.
 *
 * Parent-process only (it publishes realtime hints and invalidates the
 * parent's archive cache).
 *
 * @module memory/admission/update-memory
 */

import { getRepositories } from '@/lib/repositories/factory'
import { KEYSTONES_PER_SUBJECT_MAX, type Memory } from '@/lib/schemas/types'
import { logger } from '@/lib/logger'
import { publishRealtime } from '@/lib/realtime/bus'
import { generateEmbeddingForUser } from '@/lib/embedding/embedding-service'
import { calculateReinforcedImportance } from '../scoring'
import { keepOriginKeywords } from '../origin-keywords'
import { invalidateFrozenArchive } from '../recall/archive'
import { mirrorCommonplaceForSubjects } from '../commonplace-mirror'
import { refreshMemoryTimeZone } from '../time/calendar-refresh'
import { memoryIndex, embeddingTextFor, lexicalEmbeddingTextFor } from '../index-store'
import { dropChildMemoryIndex } from '../index-store/child-cache'
import { isJobChild } from '@/lib/process/runtime'
import { getErrorMessage } from '@/lib/error-utils'

const log = logger.child({ module: 'memory:update-memory' })

/** The fields a hand edit may change. */
export interface MemoryEditPatch {
  content?: string
  summary?: string
  keywords?: string[]
  tags?: string[]
  importance?: number
  aboutCharacterId?: string | null
  chatId?: string | null
  relatedMemoryIds?: string[]
  /** Mark or unmark the row as a standing fact. */
  keystone?: boolean
}

export type UpdateMemoryResult =
  | { ok: true; memory: Memory }
  | { ok: false; reason: 'not-found' }
  | { ok: false; reason: 'invalid-related'; invalidIds: string[] }
  /** A keystone must be hot, and a subject holds at most `KEYSTONES_PER_SUBJECT_MAX`; nothing was written. */
  | { ok: false; reason: 'keystone-refused'; message: string }
  /** The edited text could not be embedded; nothing was written. */
  | { ok: false; reason: 'embedding-failed'; message: string }

/**
 * Does the patch change the text the row is embedded as? A hand edit can
 * reach only `summary` and `content` of that text: `MemoryEditPatch` carries
 * no anchor field.
 */
function changesEmbeddedText(existing: Memory, patch: MemoryEditPatch): boolean {
  return (
    (patch.content !== undefined && patch.content !== existing.content) ||
    (patch.summary !== undefined && patch.summary !== existing.summary)
  )
}

/**
 * Why a patch may not leave the row a keystone, or null when it may. Checked
 * only when the edit makes the row a keystone or moves a keystone's subject,
 * so an ordinary edit of an existing keystone never trips the limit.
 */
async function checkKeystone(characterId: string, existing: Memory, patch: MemoryEditPatch): Promise<string | null> {
  const willBe = patch.keystone ?? !!existing.keystone
  if (!willBe) return null
  const becoming = !existing.keystone
  const subject = patch.aboutCharacterId !== undefined ? patch.aboutCharacterId : existing.aboutCharacterId ?? null
  const moving = patch.aboutCharacterId !== undefined && (patch.aboutCharacterId ?? null) !== (existing.aboutCharacterId ?? null)
  if (!becoming && !moving) return null
  if ((existing.tier ?? 'hot') !== 'hot') {
    return 'An archived memory cannot be a keystone; it belongs to the digest that replaced it.'
  }
  const held = await getRepositories().memories.countKeystones(characterId, subject, existing.id)
  if (held >= KEYSTONES_PER_SUBJECT_MAX) {
    return `A character may keep at most ${KEYSTONES_PER_SUBJECT_MAX} keystones about one subject; unmark one first.`
  }
  return null
}

/**
 * Apply a hand edit to one memory and bring its derived state with it.
 */
export async function updateMemory(
  characterId: string,
  memoryId: string,
  patch: MemoryEditPatch,
  options: { userId: string },
): Promise<UpdateMemoryResult> {
  const repos = getRepositories()
  const existing = await repos.memories.findByIdForCharacter(characterId, memoryId)
  if (!existing) return { ok: false, reason: 'not-found' }

  const update: Partial<Memory> = { ...patch }
  delete update.relatedMemoryIds

  // --- keystone: hot only, and within the per-subject limit -----------------
  const refusal = await checkKeystone(characterId, existing, patch)
  if (refusal) {
    log.debug('Refusing memory edit: keystone rule', { characterId, memoryId, reason: refusal })
    return { ok: false, reason: 'keystone-refused', message: refusal }
  }

  // --- keywords: the row keeps its own marker of origin ----------------------
  if (patch.keywords !== undefined) {
    update.keywords = keepOriginKeywords(existing.keywords, patch.keywords)
    if (JSON.stringify(update.keywords) !== JSON.stringify(patch.keywords)) {
      log.debug('Kept the memory\'s markers of origin as they were', {
        characterId,
        memoryId,
        sent: patch.keywords.length,
        stored: update.keywords.length,
      })
    }
  }

  // --- importance → reinforcedImportance -------------------------------------
  if (patch.importance !== undefined && patch.importance !== existing.importance) {
    update.reinforcedImportance = calculateReinforcedImportance(
      patch.importance,
      existing.reinforcementCount ?? 1,
    )
    log.debug('Recomputed reinforcedImportance for edited importance', {
      characterId,
      memoryId,
      importance: patch.importance,
      reinforcementCount: existing.reinforcementCount ?? 1,
      reinforcedImportance: update.reinforcedImportance,
    })
  }

  // --- relatedMemoryIds: validate, then link both sides ---------------------
  let added: string[] = []
  let removed: string[] = []
  if (patch.relatedMemoryIds !== undefined) {
    const requested = Array.from(new Set(patch.relatedMemoryIds)).filter((id) => id !== memoryId)
    const invalidIds: string[] = []
    for (const id of requested) {
      const neighbour = await repos.memories.findByIdForCharacter(characterId, id)
      if (!neighbour) invalidIds.push(id)
    }
    if (invalidIds.length > 0) {
      log.debug('Refusing memory edit: related ids missing or belong to another character', {
        characterId,
        memoryId,
        invalidIds,
      })
      return { ok: false, reason: 'invalid-related', invalidIds }
    }
    const before = new Set(existing.relatedMemoryIds ?? [])
    const after = new Set(requested)
    added = requested.filter((id) => !before.has(id))
    removed = Array.from(before).filter((id) => !after.has(id))
    update.relatedMemoryIds = requested
  }

  // --- the row, re-embedded when its embedded text changed ------------------
  // Embed first, write second: a failed embed leaves the row (and so the
  // links below, the archive and the mirror) exactly as they were. The vector
  // rides in the same row update as the text, so they never disagree on disk.
  let memory: Memory | null
  if (changesEmbeddedText(existing, patch)) {
    let embedding: Float32Array
    try {
      const merged = { ...existing, ...update } as Memory
      embedding = (await generateEmbeddingForUser(
        embeddingTextFor(merged, await refreshMemoryTimeZone()),
        undefined,
        { lexicalText: lexicalEmbeddingTextFor(merged) },
      )).embedding
    } catch (error) {
      const message = getErrorMessage(error)
      log.warn('Memory edit refused: the edited text could not be embedded', {
        characterId,
        memoryId,
        error: message,
      })
      return { ok: false, reason: 'embedding-failed', message: `Could not embed the edited memory: ${message}` }
    }
    const [row] = await memoryIndex.upsert(characterId, [{ id: memoryId, embedding, alongside: update }])
    memory = row
    // The job child keeps its own copy of the index, still holding the old vector.
    if (row) dropChildMemoryIndex(characterId)
    log.debug('Edited memory re-embedded', { characterId, memoryId })
  } else {
    memory = await repos.memories.updateForCharacter(characterId, memoryId, update)
  }
  if (!memory) return { ok: false, reason: 'not-found' }

  // Neighbour links are deltas against the rows at write time, so an
  // extraction job linking the same neighbour keeps its link (bug 231).
  for (const id of added) {
    await repos.memories.addRelatedMemoryIds(characterId, id, [memoryId])
  }
  for (const id of removed) {
    await repos.memories.removeRelatedMemoryIds(characterId, id, [memoryId])
  }
  if (added.length > 0 || removed.length > 0) {
    log.debug('Mirrored edited memory links onto neighbours', { characterId, memoryId, added, removed })
  }

  // --- caches and mirrors ---------------------------------------------------
  invalidateFrozenArchive(characterId)
  publishRealtime('memories')

  if (existing.source === 'CONSOLIDATED' && (existing.tier ?? 'hot') === 'hot') {
    // A digest's bucket is its subject (consolidation's `bucketKeyOf`); an
    // edit that moves `aboutCharacterId` touches both the old and new file.
    // The no-subject bucket has no mirror file. Never throws.
    const subjects = [existing.aboutCharacterId, memory.aboutCharacterId].filter(
      (s): s is string => typeof s === 'string' && s.length > 0
    )
    const written = await mirrorCommonplaceForSubjects(characterId, subjects)
    log.debug('Refreshed Commonplace mirror after digest edit', { characterId, memoryId, subjects, written })
  }

  log.debug('Memory edited', {
    characterId,
    memoryId,
    fields: Object.keys(patch),
  })
  return { ok: true, memory }
}

/** `updateMemory`'s arguments, as the job child hands them over host-RPC (`editMemory`). */
export interface MemoryEditRequest {
  characterId: string
  memoryId: string
  patch: MemoryEditPatch
  userId: string
}

/**
 * {@link updateMemory} from either process. The job child (an autonomous
 * room's turn calling `edit_memory`) cannot run it — it publishes realtime
 * hints and invalidates the parent's archive cache — so it asks the parent
 * over the `editMemory` host-RPC, which calls {@link editMemoryOnHost}.
 */
export async function requestMemoryEdit(request: MemoryEditRequest): Promise<UpdateMemoryResult> {
  if (isJobChild()) {
    log.debug('Routing memory edit to the parent over host-RPC', {
      characterId: request.characterId,
      memoryId: request.memoryId,
    })
    const { callHost } = await import('@/lib/background-jobs/child/host-rpc-client')
    return callHost<UpdateMemoryResult>('editMemory', request)
  }
  return editMemoryOnHost(request)
}

/**
 * The parent's half of {@link requestMemoryEdit}. The returned row leaves its
 * vector behind: a `Float32Array` does not survive the IPC trip intact, and no
 * caller needs it.
 */
export async function editMemoryOnHost(request: MemoryEditRequest): Promise<UpdateMemoryResult> {
  const result = await updateMemory(request.characterId, request.memoryId, request.patch, {
    userId: request.userId,
  })
  if (!result.ok) return result
  const { embedding: _embedding, ...rest } = result.memory
  return { ok: true, memory: rest as Memory }
}
