/**
 * Where Resend is offered (S13.P4): the inline turn error is drawn on the row
 * this rule offers Resend on, so a Staff row after the line must not hide it.
 */

import { canResendMessage } from '@/app/salon/[id]/hooks/resend-target'
import type { Message } from '@/components/chat/types'

function msg(id: string, role: Message['role'], content = 'words'): Message {
  return { id, role, content, createdAt: '2026-01-01T00:00:00Z' }
}

describe('resend target', () => {
  it('offers Resend on the last user line while nothing has answered it', () => {
    const messages = [msg('u0', 'USER'), msg('a0', 'ASSISTANT'), msg('u1', 'USER'), msg('t1', 'TOOL'), msg('a1', 'ASSISTANT', '  ')]
    expect(canResendMessage(messages, 'u1')).toBe(true)
    expect(canResendMessage(messages, 'u0')).toBe(false)
  })

  it('offers it nowhere once a reply with words has come', () => {
    const messages = [msg('u0', 'USER'), msg('a0', 'ASSISTANT')]
    expect(canResendMessage(messages, 'u0')).toBe(false)
  })

  it('is not withheld by a Staff row after the line, but is by a reply after that', () => {
    const staff = { ...msg('s1', 'ASSISTANT', 'A whisper from the Commonplace Book.'), systemSender: 'commonplaceBook' as const }
    expect(canResendMessage([msg('u1', 'USER'), staff], 'u1')).toBe(true)
    expect(canResendMessage([msg('u1', 'USER'), staff, msg('a1', 'ASSISTANT')], 'u1')).toBe(false)
  })

  it('is never offered on a non-user line', () => {
    expect(canResendMessage([msg('a0', 'ASSISTANT', '')], 'a0')).toBe(false)
    expect(canResendMessage([], 'missing')).toBe(false)
  })
})
