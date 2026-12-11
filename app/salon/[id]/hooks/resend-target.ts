/**
 * Where the Salon offers Resend.
 *
 * A user message can be resent while nothing has answered it: every line after
 * it is a tool row, a Staff row (`systemSender`: not a character's reply) or
 * an empty assistant reply (a failed or empty turn), and no later user message
 * has been posted. The Resend button reads this, and the inline turn error is
 * drawn only on the row the button is on.
 *
 * Messages are resolved by id, not by a render index: the rendered list is
 * whisper-filtered and folds tool rows into assistant bubbles, so its indices
 * diverge from the full transcript.
 *
 * @module app/salon/[id]/hooks/resend-target
 */

import type { Message } from '@/components/chat/types'

/** Whether Resend is offered on the message with this id. */
export function canResendMessage(messages: readonly Message[], messageId: string): boolean {
  const messageIndex = messages.findIndex((m) => m.id === messageId)
  const message = messages[messageIndex]
  if (!message || message.role !== 'USER') return false

  for (const msg of messages.slice(messageIndex + 1)) {
    if (msg.role === 'TOOL') continue
    // A Staff row (a Commonplace whisper, a Host notice, a Lantern note) can
    // land after the line in the same turn; it is not a reply to it.
    if (msg.systemSender) continue
    if (msg.role === 'ASSISTANT' && msg.content && msg.content.trim().length > 0) return false
    if (msg.role === 'USER') return false
  }
  return true
}
