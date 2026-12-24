/**
 * `capStack`, `offersWideView`, `stackImportance`
 * (`lib/ui/salon/call-board`).
 */

import { capStack, offersWideView, stackImportance } from '@/lib/ui/salon/call-board'
import type { Message } from '@/lib/ui/salon/types'

describe('capStack', () => {
  it('shows five or fewer in full and caps a longer stack at four', () => {
    expect(capStack([1, 2, 3, 4, 5], false)).toEqual({ shown: [1, 2, 3, 4, 5], hidden: 0 })
    expect(capStack([1, 2, 3, 4, 5, 6], false)).toEqual({ shown: [1, 2, 3, 4], hidden: 2 })
    expect(capStack([1, 2, 3, 4, 5, 6], true).hidden).toBe(0)
  })
})

describe('offersWideView', () => {
  it('is true for Librarian changes and diffs, not for openings or terminals', () => {
    expect(offersWideView({ systemSender: 'librarian', systemKind: 'edited-by-user', content: '' })).toBe(true)
    expect(offersWideView({ systemSender: 'librarian', systemKind: 'saved', content: '' })).toBe(true)
    expect(offersWideView({ systemSender: 'librarian', systemKind: 'opened-by-user', content: 'Opened.' })).toBe(false)
    expect(offersWideView({ systemSender: 'host', systemKind: 'add', content: 'x\n```diff\n+y\n```' })).toBe(true)
    expect(offersWideView({ systemSender: 'ariel', systemKind: 'session-opened', content: '```diff\n```' })).toBe(false)
  })
})

describe('stackImportance', () => {
  it('counts a Pascal outcome as high', () => {
    const roll = { systemSender: 'pascal', systemKind: 'custom-tool-result', pascalMeta: { state: 'success' } } as unknown as Message
    expect(stackImportance([roll])).toBe('high')
  })
})
