/**
 * The saved choice for the memories of a line that is deleted or regenerated
 * (`memoryCascadePreferences`): what each answer means, and how one is saved.
 *
 * A choice that removes memories removes those of the whole turn, other lines'
 * included, and is then followed without a question (the owner's ruling,
 * 2027-01-01). So it is saved with a mark that the person was told so. One saved
 * before the mark existed has none, and is asked about once more.
 *
 * Pure and client-safe.
 */

import type { MemoryCascadeAction, MemoryCascadePreferences } from '@/lib/schemas/settings.types'

/** What is done to a line: deleted, or replaced by a new version of itself. */
export type LineAct = 'delete' | 'regenerate'

/** Whether an answer removes memories. */
export function removesMemories(action: MemoryCascadeAction | null | undefined): action is 'DELETE_MEMORIES' | 'REGENERATE_MEMORIES' {
  return action === 'DELETE_MEMORIES' || action === 'REGENERATE_MEMORIES'
}

/**
 * The answer as the act takes it. A regenerate always reads the turn again with
 * the new version in it, so "delete" and "delete and regenerate" are one answer.
 */
export function actionFor(act: LineAct, action: MemoryCascadeAction): MemoryCascadeAction {
  return act === 'regenerate' && action === 'DELETE_MEMORIES' ? 'REGENERATE_MEMORIES' : action
}

/** The saved choice for an act, and whether it was saved by a person who was told that it covers the whole turn. */
export function savedCascadeChoice(
  act: LineAct,
  saved: Partial<MemoryCascadePreferences> | null | undefined,
): { action: MemoryCascadeAction; coversTurn: boolean } {
  const [action, coversTurn] = act === 'delete'
    ? [saved?.onMessageDelete, saved?.onMessageDeleteCoversTurn]
    : [saved?.onSwipeRegenerate, saved?.onSwipeRegenerateCoversTurn]
  return { action: actionFor(act, action ?? 'ASK_EVERY_TIME'), coversTurn: coversTurn === true }
}

/**
 * The fields that save a choice, its mark with it. Only for a control that says
 * beside it that the memories of the turn's other lines go too.
 */
export function cascadeChoicePatch(act: LineAct, action: MemoryCascadeAction): Partial<MemoryCascadePreferences> {
  const coversTurn = removesMemories(action)
  return act === 'delete'
    ? { onMessageDelete: action, onMessageDeleteCoversTurn: coversTurn }
    : { onSwipeRegenerate: action, onSwipeRegenerateCoversTurn: coversTurn }
}
