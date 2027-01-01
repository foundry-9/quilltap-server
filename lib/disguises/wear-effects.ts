/**
 * What follows a change of face: the `{{user}}` recompile when the operator's
 * seat changed, the private notes, the reveal memories and the held mail.
 *
 * @module disguises/wear-effects
 */

import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import type { ChatParticipantBase } from '@/lib/schemas/chat.types'
import { isParticipantPresent } from '@/lib/schemas/chat.types'
import type { DisguiseAnnouncement } from '@/lib/schemas/chat-disguise-timeline.types'
import { compileAllIdentityStacks } from '@/lib/services/system-prompt-compiler/compiler'
import {
  buildLetInNote,
  buildWearerNote,
  postDisguiseNote,
  queueRevealMemories,
  type DisguiseChange,
} from '@/lib/services/host-notifications/disguise-announcements'
import { releaseHeldMail } from '@/lib/post-office/held-mail'
import type { DisguiseLedger, Wearing } from './ledger'
import type { WearRoom } from './wear-room'

const CONTEXT = 'disguises'

/**
 * `{{user}}` follows the operator's seat's face. The ledger row took every
 * stored stack of the chat with it when it was written (`appendDisguiseRow`),
 * because each was built from it; they are compiled again here. One that
 * cannot be is missing, and the turn then builds its own.
 */
export async function recompileIfOperatorSeat(room: WearRoom, operatorPlays: boolean): Promise<void> {
  if (!operatorPlays) return
  try {
    await compileAllIdentityStacks(room.chat)
    logger.debug('[Disguises] Recompiled identity stacks after the operator\'s seat changed face', { context: CONTEXT, chatId: room.chat.id })
  } catch (error) {
    logger.warn('[Disguises] Could not recompile identity stacks after a change of face; the turns build their own', { context: CONTEXT, chatId: room.chat.id, error: getErrorMessage(error) })
  }
}

/** Announce, privately note, recompile, memorise and release: the effects every change shares. */
export async function afterChange(room: WearRoom, input: {
  change: DisguiseChange | 'audience'
  ledgerAfter: DisguiseLedger
  wearing: Wearing | null
  previous: Wearing | null
  announcement: DisguiseAnnouncement
  newlyKnowing: ChatParticipantBase[]
  /** The operator plays the changing seat, so `{{user}}` may name it (ignored for `audience`). */
  operatorPlays?: boolean
}): Promise<number> {
  const { chat, seat, wearer } = room
  if (input.change !== 'audience') await recompileIfOperatorSeat(room, input.operatorPlays === true)

  // The private notes: the wearer, and each seat newly in on it.
  if (input.change !== 'audience') {
    const note = buildWearerNote({
      change: input.change,
      wearerName: wearer.name,
      disguiseName: input.wearing?.snapshot.name ?? null,
      previousName: input.previous?.snapshot.name ?? null,
      announcement: input.announcement,
    })
    if (seat.controlledBy !== 'user') await postDisguiseNote(chat.id, note, [seat.id])
  }
  if (input.wearing && input.announcement !== 'reveal') {
    const who = input.ledgerAfter.audience(input.wearing)
    for (const knower of input.newlyKnowing) {
      if (knower.controlledBy === 'user') continue
      const knowerName = (await room.repos.characters.findByIdRaw(knower.characterId!).catch((error: unknown) => {
        logger.debug('[Disguises] Could not read a knower\'s name; the note says "you"', { context: CONTEXT, chatId: chat.id, error: getErrorMessage(error) })
        return null
      }))?.name ?? 'you'
      await postDisguiseNote(chat.id, buildLetInNote({
        knowerName,
        disguiseName: input.wearing.snapshot.name,
        wearerName: wearer.name,
        everyoneKnows: who.everyone,
      }), [knower.id])
    }
  }

  // Those who learn the truth remember it.
  // On a change the newly-knowing seats are those let in on the NEW face
  // (`newlyKnowing` is asked of the wearing now on); only a take-off's reveal
  // is about the one that closed.
  const learnedOf = input.change === 'take-off' ? input.previous : input.wearing
  if (learnedOf && input.newlyKnowing.length > 0) {
    await queueRevealMemories({
      chatId: chat.id,
      wearerId: wearer.id,
      wearerName: wearer.name,
      disguiseName: learnedOf.snapshot.name,
      metAt: learnedOf.from,
      learners: input.newlyKnowing.map(p => ({ characterId: p.characterId!, controlledBy: p.controlledBy })),
    })
  }

  // Letters waiting for the disguise now worn.
  if (input.wearing && (input.change === 'put-on' || input.change === 'change')) {
    return releaseHeldMail(input.wearing.disguiseId, wearer)
  }
  return 0
}

/** Seats that did not know before and do now. */
export function newlyKnowing(room: WearRoom, before: DisguiseLedger, after: DisguiseLedger, wearingBefore: Wearing | null, wearingAfter: Wearing | null): ChatParticipantBase[] {
  return room.chat.participants.filter(p => {
    if (p.id === room.seat.id || p.type !== 'CHARACTER' || !isParticipantPresent(p.status)) return false
    const viewer = { kind: 'seat' as const, participantId: p.id }
    const knewBefore = wearingBefore ? before.knows(wearingBefore, viewer) : false
    const knowsAfter = wearingAfter ? after.knows(wearingAfter, viewer) : false
    return knowsAfter && !knewBefore
  })
}
