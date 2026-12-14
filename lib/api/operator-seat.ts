/**
 * The seatless-chat guard: in an ordinary chat where the operator plays
 * nobody (no played or taken-over seat), nothing may be posted in the
 * operator's voice — a message, an Inform, an announcement or a letter —
 * until they take over a character or add one they play. Asking the cast to
 * speak, regenerating, swiping, editing and deleting are not operator posts
 * and stay available. Autonomous rooms are not ordinary chats and are not
 * affected.
 *
 * Every operator-post route calls {@link refuseSeatlessOperatorPost} before it
 * writes; the client draws the same condition as the composer's notice.
 *
 * Design of record: docs/developer/features/complete/new-chat-chat-as-or-autonomous.md
 *
 * @module api/operator-seat
 */

import type { NextResponse } from 'next/server'
import { logger } from '@/lib/logger'
import { errorResponse } from '@/lib/api/responses'
import { isSeatlessOrdinaryChat } from '@/lib/schemas/chat.types'
import type { ErrorResponse } from '@/lib/api/contract/errors'

/** The stable code a seatless operator post is refused with (409). */
export const OPERATOR_SEAT_REQUIRED = 'OPERATOR_SEAT_REQUIRED'

/**
 * The stable code (409) for taking a character in an autonomous room without
 * `convertToSalon: true`: the room would become an ordinary chat for good, so
 * the client asks first (`app/api/v1/chats/[id]/actions/participants.ts`).
 */
export const AUTONOMOUS_ROOM_CONVERSION_REQUIRED = 'AUTONOMOUS_ROOM_CONVERSION_REQUIRED'

/** A 409 when the chat is a seatless ordinary chat; otherwise null. */
export function refuseSeatlessOperatorPost(
  chat: Parameters<typeof isSeatlessOrdinaryChat>[0] & { id: string },
  what: string,
): NextResponse<ErrorResponse> | null {
  if (!isSeatlessOrdinaryChat(chat)) return null
  logger.info('[OperatorSeat] Refused an operator post in a chat where the operator plays nobody', {
    chatId: chat.id,
    what,
  })
  return errorResponse(
    'Take over a character or add one you play before you write in this chat.',
    409,
    { code: OPERATOR_SEAT_REQUIRED },
  )
}
