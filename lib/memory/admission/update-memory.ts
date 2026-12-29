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
 *   - the row may change while the provider is answering, so it is read again
 *     before the write and the edit is worked out anew from it; if the vector
 *     no longer fits the text the row would hold, the text is embedded again,
 *     up to `MEMORY_EDIT_EMBED_LIMIT` times (#1076);
 *   - an editor that sends the values it opened with (`loaded`) is refused when
 *     a field it changes was changed by someone else since (#1095);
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
 *   - a digest's Commonplace mirror bucket(s) are owed before the row is
 *     written (`../commonplace-owed.ts`) and rewritten through
 *     `mirrorCommonplaceForSubjects`, the same writer consolidation uses.
 *
 * Parent-process only (it publishes realtime hints and invalidates the
 * parent's archive cache).
 *
 * @module memory/admission/update-memory
 */

import { getRepositories } from '@/lib/repositories/factory'
import { KEYSTONES_PER_SUBJECT_MAX, type Memory } from '@/lib/schemas/types'
import { embeddedMemoryHash } from '@/lib/database/embedded-text-hash'
import { logger } from '@/lib/logger'
import { publishRealtime } from '@/lib/realtime/bus'
import { generateEmbeddingForUser } from '@/lib/embedding/embedding-service'
import { calculateReinforcedImportance } from '../scoring'
import { keepOriginKeywords, withoutOriginKeywords } from '../origin-keywords'
import { invalidateFrozenArchive } from '../recall/archive'
import { mirrorCommonplaceForSubjects } from '../commonplace-mirror'
import { subjectsOfDigests, whileDigestsChange, type OweCommonplaceFiles } from '../commonplace-owed'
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

/**
 * What the editor was showing when it was opened, for the fields it changes.
 * Exactly as read: untrimmed, and with or without the markers of origin.
 */
export type MemoryLoadedValues = Pick<MemoryEditPatch, 'content' | 'summary' | 'keywords' | 'importance' | 'keystone'>

/**
 * What an edit does, worked out from the row as it stands. Called for every
 * reading of the row, so an edit that rewrites the text it finds (search and
 * replace) starts from the current text each time; the last call is the one
 * written. Null when the row leaves it nothing to change.
 */
export type MemoryEditPlanner = (current: Memory) => MemoryEditPatch | null

/** How many times one edit may be embedded while its row keeps changing. */
const MEMORY_EDIT_EMBED_LIMIT = 3

export type UpdateMemoryResult =
  | { ok: true; memory: Memory }
  | { ok: false; reason: 'not-found' }
  /** The {@link MemoryEditPlanner} found nothing to change in the row as it stands. */
  | { ok: false; reason: 'nothing-to-change' }
  /** The row's text changed every time the edit was embedded; nothing was written. */
  | { ok: false; reason: 'changed-meanwhile'; message: string }
  /** Someone else changed these fields after the editor read them ({@link MemoryLoadedValues}); nothing was written. */
  | { ok: false; reason: 'edited-elsewhere'; fields: string[]; message: string }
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

function sameList(sent: string[], stored: string[] | null | undefined): boolean {
  return JSON.stringify(sent) === JSON.stringify(stored ?? [])
}

/** The fields of a patch that say something the row does not already say. */
function withoutUnchangedFields(existing: Memory, patch: MemoryEditPatch): MemoryEditPatch {
  const edit = { ...patch }
  if (edit.content === existing.content) delete edit.content
  if (edit.summary === existing.summary) delete edit.summary
  if (edit.importance === existing.importance) delete edit.importance
  if (edit.keystone === !!existing.keystone) delete edit.keystone
  if ((edit.aboutCharacterId ?? null) === (existing.aboutCharacterId ?? null)) delete edit.aboutCharacterId
  if ((edit.chatId ?? null) === (existing.chatId ?? null)) delete edit.chatId
  if (edit.keywords && sameList(keepOriginKeywords(existing.keywords, edit.keywords), existing.keywords)) {
    delete edit.keywords
  }
  if (edit.tags && sameList(edit.tags, existing.tags)) delete edit.tags
  if (edit.relatedMemoryIds && sameList(edit.relatedMemoryIds, existing.relatedMemoryIds)) delete edit.relatedMemoryIds
  return edit
}

/**
 * The fields of an edit that no longer hold what the editor loaded, so writing
 * them would undo someone else's change (#1095). A field that already says what
 * the edit says is no conflict, and neither is one the editor did not name.
 */
function fieldsEditedElsewhere(existing: Memory, edit: MemoryEditPatch, loaded: MemoryLoadedValues): string[] {
  const wanted = withoutUnchangedFields(existing, edit)
  const moved: Record<keyof MemoryLoadedValues, boolean> = {
    summary: loaded.summary !== undefined && loaded.summary !== existing.summary,
    content: loaded.content !== undefined && loaded.content !== existing.content,
    keywords: loaded.keywords !== undefined &&
      !sameList(withoutOriginKeywords(loaded.keywords), withoutOriginKeywords(existing.keywords)),
    importance: loaded.importance !== undefined && loaded.importance !== existing.importance,
    keystone: loaded.keystone !== undefined && loaded.keystone !== !!existing.keystone,
  }
  return (Object.keys(moved) as Array<keyof MemoryLoadedValues>)
    .filter((field) => moved[field] && wanted[field] !== undefined)
}

type EditRefusal = Extract<UpdateMemoryResult, { ok: false }>

/** The row update one patch makes, and the neighbours whose links follow it. */
interface PreparedEdit {
  ok: true
  update: Partial<Memory>
  added: string[]
  removed: string[]
}

/** Check a patch against the row as read, and derive the fields that follow from it. */
async function prepareEdit(
  existing: Memory,
  patch: MemoryEditPatch,
): Promise<PreparedEdit | EditRefusal> {
  const { characterId, id: memoryId } = existing
  const repos = getRepositories()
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

  return { ok: true, update, added, removed }
}

/** An edit as it was written: the row before and after, and what it changed. */
interface WrittenEdit extends PreparedEdit {
  /** The row the edit was worked out from. */
  before: Memory
  memory: Memory
  fields: string[]
}

/**
 * The subjects whose Commonplace file an edit of `before` changes. A digest's
 * bucket is its subject (consolidation's `bucketKeyOf`); an edit that moves
 * `aboutCharacterId` touches both the old and the new file. A cold digest is in
 * no file.
 */
function mirroredSubjects(before: Memory, after: Partial<Memory>): Set<string> {
  return (before.tier ?? 'hot') === 'hot' ? subjectsOfDigests([before, { ...before, ...after }]) : new Set()
}

/**
 * Write the row, re-embedded when its embedded text changed.
 *
 * Embed first, write second: a failed embed leaves the row (and so its links,
 * the archive and the mirror) exactly as they were. The vector rides in the
 * same row update as the text, so they never disagree on disk. Each pass
 * starts from a fresh read and either writes or embeds, so the wait for the
 * provider is always followed by another read (#1076).
 */
async function writeEdit(
  characterId: string,
  memoryId: string,
  patch: MemoryEditPatch | MemoryEditPlanner,
  loaded: MemoryLoadedValues | undefined,
  owe: OweCommonplaceFiles,
): Promise<WrittenEdit | EditRefusal> {
  const { memories } = getRepositories()
  let fixedEdit: MemoryEditPatch | null = null
  /** The last embedding made, and the hash of the text it was made from. */
  let embedded: { textHash: string; vector: Float32Array } | null = null

  for (let pass = 0; pass <= MEMORY_EDIT_EMBED_LIMIT; pass++) {
    const before = await memories.findByIdForCharacter(characterId, memoryId)
    if (!before) return { ok: false, reason: 'not-found' }

    let edit: MemoryEditPatch | null
    if (typeof patch === 'function') {
      edit = patch(before)
      if (!edit) {
        log.debug('Memory edit has nothing to change in the row as it stands', { characterId, memoryId, pass })
        return { ok: false, reason: 'nothing-to-change' }
      }
    } else {
      // An API caller may send every field of the memory. One that matched the row at
      // the first read is not part of the edit, and must not undo a later change.
      edit = fixedEdit ??= withoutUnchangedFields(before, patch)
    }

    const elsewhere = loaded ? fieldsEditedElsewhere(before, edit, loaded) : []
    if (elsewhere.length > 0) {
      log.debug('Refusing memory edit: changed elsewhere since the editor read it', {
        characterId,
        memoryId,
        pass,
        fields: elsewhere,
      })
      return {
        ok: false,
        reason: 'edited-elsewhere',
        fields: elsewhere,
        message: `Changed elsewhere since it was opened: ${elsewhere.join(', ')}.`,
      }
    }

    const prepared = await prepareEdit(before, edit)
    if (!prepared.ok) return prepared
    const { update } = prepared
    const fields = Object.keys(edit)

    if (!changesEmbeddedText(before, edit)) {
      owe(characterId, mirroredSubjects(before, update))
      const memory = await memories.updateForCharacter(characterId, memoryId, update)
      return memory ? { ...prepared, before, memory, fields } : { ok: false, reason: 'not-found' }
    }

    const merged = { ...before, ...update } as Memory
    const textHash = embeddedMemoryHash(merged)
    if (embedded && embedded.textHash === textHash) {
      owe(characterId, mirroredSubjects(before, update))
      const [memory] = await memoryIndex.upsert(characterId, [{
        id: memoryId,
        embedding: embedded.vector,
        alongside: update,
        expectedTextHash: embeddedMemoryHash(before),
      }])
      if (memory) {
        // The job child keeps its own copy of the index, still holding the old vector.
        dropChildMemoryIndex(characterId)
        log.debug('Edited memory re-embedded', { characterId, memoryId, embeddings: pass })
        return { ...prepared, before, memory, fields }
      }
      // The row is gone or its text changed; the next read tells which.
      log.debug('Edited memory not written: the row changed first', { characterId, memoryId, pass })
      continue
    }

    if (pass === MEMORY_EDIT_EMBED_LIMIT) break
    if (embedded) {
      log.debug('Memory changed while its edit was being embedded; embedding again', { characterId, memoryId, pass })
    }
    try {
      const { embedding } = await generateEmbeddingForUser(
        embeddingTextFor(merged, await refreshMemoryTimeZone()),
        undefined,
        { lexicalText: lexicalEmbeddingTextFor(merged) },
      )
      embedded = { textHash, vector: embedding }
    } catch (error) {
      const message = getErrorMessage(error)
      log.warn('Memory edit refused: the edited text could not be embedded', {
        characterId,
        memoryId,
        error: message,
      })
      return { ok: false, reason: 'embedding-failed', message: `Could not embed the edited memory: ${message}` }
    }
  }

  log.warn('Memory edit refused: the memory kept changing while it was being embedded', { characterId, memoryId })
  return { ok: false, reason: 'changed-meanwhile', message: 'The memory kept changing while it was being saved.' }
}

/**
 * Apply a hand edit to one memory and bring its derived state with it.
 *
 * A plain `patch` sets fields: a change someone else makes to another field
 * while this edit is being embedded is kept, and on the same field this edit
 * wins, unless `options.loaded` says what the editor had read there: then an
 * edit over someone else's change is refused as `edited-elsewhere` (#1095).
 * An edit computed from the row's text passes a {@link MemoryEditPlanner}
 * instead, so it never writes back text it read before the wait.
 */
export async function updateMemory(
  characterId: string,
  memoryId: string,
  patch: MemoryEditPatch | MemoryEditPlanner,
  options: { userId: string; loaded?: MemoryLoadedValues },
): Promise<UpdateMemoryResult> {
  const written = await whileDigestsChange((owe) => writeEdit(characterId, memoryId, patch, options.loaded, owe))
  if (!written.ok) return written
  const { before: existing, memory, added, removed, fields } = written
  const repos = getRepositories()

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

  const subjects = [...mirroredSubjects(existing, memory)]
  if (subjects.length > 0) {
    // Never throws. A file that failed stays owed.
    const mirrored = await mirrorCommonplaceForSubjects(characterId, subjects)
    log.debug('Refreshed Commonplace mirror after digest edit', { characterId, memoryId, subjects, written: mirrored })
  }

  log.debug('Memory edited', {
    characterId,
    memoryId,
    fields,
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
