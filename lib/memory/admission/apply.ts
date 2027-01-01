/**
 * The writes behind an admission decision and a fold, in the parent.
 *
 * Every write here lands on the parent's read-write connection and returns the
 * row as it now stands — no buffered local views (admission moved out of the
 * job child in Phase C). Counts, footnotes and links are written as deltas
 * against the row at write time (`incrementReinforcement`,
 * `appendReinforcementFootnotes`, `addRelatedMemoryIds`), so two admissions of
 * the same row never overwrite each other's (bugs 182, 231).
 *
 * @module memory/admission/apply
 */

import type { Memory } from '@/lib/schemas/types'
import { getRepositories } from '@/lib/repositories/factory'
import { logger } from '@/lib/logger'
import { embeddedMemoryHash } from '@/lib/database/embedded-text-hash'
import { generateEmbeddingForUser } from '@/lib/embedding/embedding-service'
import { memoryIndex, embeddingTextFor, lexicalEmbeddingTextFor } from '../index-store'
import { calculateReinforcedImportance } from '../scoring'
import { refreshMemoryTimeZone } from '../time/calendar-refresh'
import type { FoldPlan } from './fold'
import type { AdmissionRow } from './types'
import { isJobChild } from '@/lib/process/runtime'
import { getErrorMessage } from '@/lib/error-utils'

const log = logger.child({ module: 'memory:admission:apply' })

/** A row without its vector, for outcomes and the host-RPC reply. */
export function withoutEmbedding(memory: Memory): Memory {
  if (memory.embedding === undefined) return memory
  const { embedding: _embedding, ...rest } = memory
  return rest as Memory
}

/**
 * Insert a new row together with its embedding and cache the vector. The
 * embedding rides in the `create` itself, so no row exists without its vector
 * (invariant 4) and none is written twice.
 */
export async function insertRow(row: AdmissionRow, embedding: Float32Array): Promise<Memory> {
  const importance = row.importance ?? 0.5
  const memory = await getRepositories().memories.create(
    {
      characterId: row.characterId,
      content: row.content,
      summary: row.summary,
      keywords: row.keywords ?? [],
      tags: row.tags ?? [],
      importance,
      aboutCharacterId: row.aboutCharacterId || null,
      chatId: row.chatId || null,
      projectId: row.projectId ?? null,
      source: row.source || 'MANUAL',
      sourceMessageId: row.sourceMessageId || null,
      sceneCloseId: row.sceneCloseId ?? null,
      witnessedContext: row.witnessedContext ?? null,
      occurredAt: row.occurredAt ?? null,
      narrativeTime: row.narrativeTime ?? null,
      entities: row.entities ?? [],
      kind: row.kind ?? 'semantic',
      reinforcementCount: 1,
      relatedMemoryIds: [],
      // Bug 216: one formula for every writer — at count 1 it equals importance.
      reinforcedImportance: calculateReinforcedImportance(importance, 1),
      embedding,
    },
    row.sourceMessageTimestamp
      ? { createdAt: row.sourceMessageTimestamp, updatedAt: row.sourceMessageTimestamp }
      : undefined,
  )
  // A new row is always hot.
  await memoryIndex.indexInserted(row.characterId, [{ id: memory.id, embedding, tier: 'hot' }])
  log.debug('New memory persisted', { characterId: row.characterId, memoryId: memory.id, source: row.source })
  return memory
}

/**
 * Re-embed a row from its current text and write the vector through the index
 * (tier kept). Answers the new vector, or null when the row did not take it:
 *
 *  - the embedding or the write failed, and the row keeps the vector it has;
 *  - the row was edited (or deleted) while the provider was answering. The edit
 *    wrote the vector of its own text, which stays (L100).
 */
export async function reembedRow(memory: Memory): Promise<Float32Array | null> {
  try {
    const { embedding } = await generateEmbeddingForUser(
      embeddingTextFor(memory, await refreshMemoryTimeZone()),
      undefined,
      { priority: 'background', lexicalText: lexicalEmbeddingTextFor(memory) },
    )
    const [row] = await memoryIndex.upsert(memory.characterId, [
      { id: memory.id, embedding, tier: memory.tier === 'cold' ? 'cold' : 'hot', madeFrom: embeddedMemoryHash(memory) },
    ])
    if (!row) {
      log.debug('Memory changed or went while it was re-embedded; the vector is not used', { memoryId: memory.id })
      return null
    }
    log.debug('Re-embedded memory', { memoryId: memory.id })
    return embedding
  } catch (error) {
    log.warn('Failed to re-embed memory; it keeps its old vector', {
      memoryId: memory.id,
      error: getErrorMessage(error),
    })
    return null
  }
}

/**
 * The row once more, for a caller that read it before a wait: an edit made
 * meanwhile left another text and another vector there. When the row is gone or
 * cannot be read, `known` without its vector, because nobody can say which one
 * the row holds. The caller's next write finds out whether the row is there.
 */
export async function asItNowStands(known: Memory): Promise<Memory> {
  let row: Memory | null = null
  try {
    row = await getRepositories().memories.findByIdForCharacter(known.characterId, known.id)
  } catch (error) {
    log.warn('Could not read a memory again', { memoryId: known.id, error: getErrorMessage(error) })
  }
  log.debug('Read a memory again', { memoryId: known.id, found: row !== null })
  return row ?? withoutEmbedding(known)
}

/**
 * Write a fold plan to its survivor and re-embed it when the plan says so.
 * Returns the survivor as it now stands, or null when nothing landed (the row
 * is gone). The first write that lands is the commit point: once the survivor
 * holds what the absorbed sources knew, a later miss is logged and the fold
 * stands, so a caller deleting the absorbed rows does not keep them beside a
 * survivor that already took them in.
 *
 * The re-embed reads the survivor first, because the caller's copy may be older
 * than an edit: a vector of the old words with the new detail would be refused,
 * and the row would keep one without the detail.
 *
 * The returned row carries its vector (the new one after a re-embed). When the
 * row did not take the new vector it is read again, so an edit made during the
 * re-embed is in the answer; if that read finds nothing, no vector is. Without
 * a `userId` a changed survivor keeps its old vector (logged) until the next
 * reindex.
 *
 * Parent only. In the job child every write buffers and returns `undefined`,
 * which this cannot tell from a missing row, so it refuses rather than report
 * a landed fold as failed.
 */
export async function applyFold(
  survivor: Memory,
  plan: FoldPlan,
  opts: { userId?: string } = {},
): Promise<Memory | null> {
  if (isJobChild()) {
    throw new Error('applyFold writes in the parent only; the job child cannot read its buffered writes back')
  }
  const repos = getRepositories()
  const { characterId, id } = survivor
  let current: Memory = survivor
  let landed = false
  const missed = (step: string): null | undefined => {
    if (!landed) {
      log.warn('Fold target is gone; nothing folded', { survivorId: id, characterId, step })
      return null
    }
    log.warn('Fold step missed after the fold landed; the fold stands', { survivorId: id, characterId, step })
    return undefined
  }

  if (plan.footnotes.length > 0) {
    const written = await repos.memories.appendReinforcementFootnotes(characterId, id, plan.footnotes)
    if (!written) {
      if (missed('footnotes') === null) return null
    } else {
      current = { ...current, content: written.content }
      landed = true
    }
  }

  if (Object.keys(plan.patch).length > 0) {
    const row = await repos.memories.updateForCharacter(characterId, id, plan.patch)
    if (!row) {
      if (missed('anchors') === null) return null
    } else {
      current = row
      landed = true
    }
  }

  if (plan.addLinks.length > 0) {
    const links = await repos.memories.addRelatedMemoryIds(characterId, id, plan.addLinks)
    if (!links) {
      if (missed('links') === null) return null
    } else {
      current = { ...current, relatedMemoryIds: links }
      landed = true
    }
  }

  if (plan.reinforcementDelta > 0) {
    const counted = await repos.memories.incrementReinforcement(
      characterId,
      id,
      plan.reinforcedAt ?? new Date().toISOString(),
      plan.reinforcementDelta,
    )
    if (!counted) {
      if (missed('reinforcement') === null) return null
    } else {
      current = { ...current, ...counted }
      landed = true
    }
  }

  let reembedded = false
  if (plan.reembed && landed) {
    if (opts.userId) {
      current = await asItNowStands(current)
      const embedding = await reembedRow(current)
      if (embedding) {
        current = { ...current, embedding }
        reembedded = true
      } else {
        current = await asItNowStands(current)
      }
    } else {
      log.warn('Survivor changed but no userId to re-embed with', { survivorId: id })
    }
  }

  log.debug('Folded into survivor', {
    survivorId: id,
    characterId,
    footnotes: plan.footnotes.length,
    anchors: Object.keys(plan.patch),
    links: plan.addLinks.length,
    reinforcementDelta: plan.reinforcementDelta,
    reembedded,
  })
  return current
}

/**
 * A hand-written candidate folded into a row raises that row's importance to
 * the one asked for, when higher, and recomputes `reinforcedImportance` from
 * the row's count. (It never folds into an extracted row: the decider links it
 * instead.)
 */
export async function raiseImportance(memory: Memory, requested: number | undefined): Promise<Memory> {
  if (requested === undefined || requested <= memory.importance) return memory
  const updated = await getRepositories().memories.updateForCharacter(memory.characterId, memory.id, {
    importance: requested,
    reinforcedImportance: calculateReinforcedImportance(requested, memory.reinforcementCount ?? 1),
  })
  if (!updated) {
    log.warn('Failed to raise the importance of a row a manual memory folded into', { memoryId: memory.id })
    return memory
  }
  log.debug('Raised importance for a manual write', { memoryId: memory.id, importance: requested })
  return updated
}
