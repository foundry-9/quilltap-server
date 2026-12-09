/**
 * A wearing's outfit and face: the outfit history entry to change back to,
 * dressing the part, changing back, the newcomer's outfit line, and the face
 * from before a wearing. Each is never fatal.
 *
 * @module disguises/wear-wardrobe
 */

import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import type { DisguiseSnapshot } from '@/lib/schemas/disguise.types'
import { loadWearablePool } from '@/lib/wardrobe/pool'
import { commitFitting, composeFittingFromRefs } from '@/lib/wardrobe/fitting'
import { notifyWardrobeChanged } from '@/lib/wardrobe/outfit-change-effects'
import { rollbackWardrobe } from '@/lib/wardrobe/history/rollback'
import { operatorWardrobeProvenance } from '@/lib/wardrobe/history/operator-provenance'
import type { WearRoom } from './wear-room'
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id'

const CONTEXT = 'disguises'

/** The outfit history entry current now, or null. */
export async function currentOutfitEntry(room: WearRoom): Promise<number | null> {
  try {
    const entries = await room.repos.wardrobeHistory.findEntries(room.chat.id, room.wearer.id)
    const current = entries.find(e => e.isCurrent) ?? entries[entries.length - 1]
    return current ? current.entryIndex : null
  } catch (error) {
    logger.warn('[Disguises] Could not read the outfit history; there will be no changing back', { context: CONTEXT, chatId: room.chat.id, error: getErrorMessage(error) })
    return null
  }
}

/** Put the disguise's outfit on as one fitting. Never fatal: unresolved references are reported. */
export async function dressThePart(
  room: WearRoom,
  snapshot: DisguiseSnapshot,
  announce: 'change' | 'none',
): Promise<string[]> {
  if (snapshot.outfit.length === 0) return []
  try {
    const pool = await loadWearablePool(room.repos, room.wearer.id, undefined, { chatId: room.chat.id, operator: true })
    const { slots, skipped } = composeFittingFromRefs(pool, snapshot.outfit)
    if (skipped.length === snapshot.outfit.length) return skipped
    const outcome = await commitFitting(room.repos, { chatId: room.chat.id, pool, slots, source: 'ui' })
    if (!outcome.ok) {
      logger.warn('[Disguises] The disguise\'s outfit could not go on', { context: CONTEXT, chatId: room.chat.id, reason: outcome.message })
      return snapshot.outfit
    }
    await notifyWardrobeChanged(
      room.repos,
      {
        userId: SINGLE_USER_ID,
        chatId: room.chat.id,
        characterId: room.wearer.id,
        provenance: operatorWardrobeProvenance(room.chat),
      },
      '[Disguises] dress-the-part',
      { announce },
    )
    return skipped
  } catch (error) {
    logger.warn('[Disguises] Dressing the part failed; the disguise stays on', { context: CONTEXT, chatId: room.chat.id, error: getErrorMessage(error) })
    return snapshot.outfit
  }
}

/** Roll the outfit back to before the disguise's went on. Never fatal. */
export async function changeBack(room: WearRoom, entryIndex: number, announce: 'change' | 'none'): Promise<void> {
  try {
    const pool = await loadWearablePool(room.repos, room.wearer.id, undefined, { chatId: room.chat.id, operator: true })
    const outcome = await rollbackWardrobe(room.repos, {
      chatId: room.chat.id,
      pool,
      index: entryIndex,
      context: {
        userId: SINGLE_USER_ID,
        chatId: room.chat.id,
        characterId: room.wearer.id,
        provenance: operatorWardrobeProvenance(room.chat),
      },
      source: 'ui',
      announce,
    })
    logger.debug('[Disguises] Changed back out of the disguise\'s outfit', { context: CONTEXT, chatId: room.chat.id, ok: outcome.ok })
  } catch (error) {
    logger.warn('[Disguises] Could not change back; the clothes stay on', { context: CONTEXT, chatId: room.chat.id, error: getErrorMessage(error) })
  }
}

/**
 * The face before a wearing went on: the avatar timeline's latest row before
 * `from` that is the wearer's own face. A row bound by a disguise, or drawn
 * while the seat wore any disguise (a generated or cached avatar inside a
 * wearing's `[from, to)`), is the disguise's face, not theirs — so after a
 * change A → B, or a rename that opened a new wearing, taking B off restores
 * the face from before A.
 */
export async function faceBefore(room: WearRoom, from: string): Promise<string | null> {
  try {
    const rows = await room.repos.avatarTimeline.findByChatId(room.chat.id)
    const wearings = room.ledger.wearingsOf(room.seat.id)
    // The chat's baseline is the wearer's own starting face even when a seat
    // arrived in disguise at casting (both are dated the epoch).
    const inAWearing = (r: { effectiveAt: string; source: string }) =>
      r.source !== 'baseline' && wearings.some(w => r.effectiveAt >= w.from && (w.to === null || r.effectiveAt < w.to))
    const before = rows
      .filter(r => r.characterId === room.wearer.id && r.effectiveAt < from && r.source !== 'disguise' && !inAWearing(r))
      .sort((a, b) => (a.effectiveAt < b.effectiveAt ? -1 : 1))
    logger.debug('[Disguises] Chose the face from before the wearing', {
      context: CONTEXT,
      chatId: room.chat.id,
      participantId: room.seat.id,
      wearings: wearings.length,
      candidates: before.length,
    })
    return before.length > 0 ? before[before.length - 1].imageId : null
  } catch (error) {
    logger.warn('[Disguises] Could not read the avatar timeline; the default face comes back', { context: CONTEXT, chatId: room.chat.id, error: getErrorMessage(error) })
    return null
  }
}

/** Aurora's opening-outfit line for the newcomer, under the name the room now knows. Never fatal. */
export async function announceArrivalOutfit(room: WearRoom, name: string): Promise<void> {
  try {
    const { announceOpeningOutfit } = await import('@/lib/chat/opening/arrival')
    const { resolveProjectMountPointIds } = await import('@/lib/mount-index/reach')
    await announceOpeningOutfit(room.repos, room.chat, room.wearer, name, await resolveProjectMountPointIds(room.chat.projectId ?? null))
  } catch (error) {
    logger.warn('[Disguises] Could not post the newcomer\'s outfit line', { context: CONTEXT, chatId: room.chat.id, error: getErrorMessage(error) })
  }
}
