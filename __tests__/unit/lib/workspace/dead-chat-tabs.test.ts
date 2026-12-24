/** Which restored tabs name a chat, what is asked about them, and which close. */

import { chatIdOfTab, deadChatTabIds, existingChatsUrl, restoredChatIds } from '@/lib/workspace/dead-chat-tabs'
import type { WorkspaceTab } from '@/lib/workspace/types'

const tab = (id: string, kind: string, chatId?: unknown, parentTabId?: string) =>
  ({ id, kind, payload: chatId === undefined ? undefined : { chatId }, parentTabId }) as unknown as WorkspaceTab

describe('chatIdOfTab', () => {
  it.each(['salon', 'terminal', 'document'])('reads the chat of a %s tab', (kind) => {
    expect(chatIdOfTab(tab('t', kind, 'h1'))).toBe('h1')
  })

  it.each([
    ['another kind of tab', tab('t', 'settings', 'h1')],
    ['no payload', tab('t', 'salon')],
    ['an empty id', tab('t', 'salon', '')],
    ['an id that is no string', tab('t', 'salon', 7)],
  ])('is null for %s', (_name, value) => {
    expect(chatIdOfTab(value)).toBeNull()
  })
})

describe('restoredChatIds', () => {
  it('names each chat once', () => {
    expect(restoredChatIds([tab('1', 'salon', 'a'), tab('2', 'terminal', 'a'), tab('3', 'settings'), tab('4', 'salon', 'b')])).toEqual(['a', 'b'])
    expect(restoredChatIds(null)).toEqual([])
  })

  it('asks about no more than 200', () => {
    const many = Array.from({ length: 205 }, (_, i) => tab(`t${i}`, 'salon', `h${i}`))
    expect(restoredChatIds(many)).toHaveLength(200)
  })
})

describe('existingChatsUrl', () => {
  it('asks which of the ids exist', () => {
    expect(existingChatsUrl(['a', 'b c'])).toBe('/api/v1/chats?action=existing&ids=a%2Cb%20c')
  })
})

describe('deadChatTabIds', () => {
  const restored = [
    tab('doc-alone', 'document', 'gone2', 'other'),
    tab('salon-gone', 'salon', 'gone'),
    tab('salon-live', 'salon', 'live'),
    tab('term-gone', 'terminal', 'gone', 'salon-gone'),
    tab('settings', 'settings'),
  ]

  it('closes the tops of dead chains first, then dead children', () => {
    expect(deadChatTabIds(restored, ['live'])).toEqual(['salon-gone', 'doc-alone', 'term-gone'])
  })

  it('leaves open a tab whose chat was past the 200 the server was asked about', () => {
    const many = Array.from({ length: 205 }, (_, i) => tab(`t${i}`, 'salon', `h${i}`))
    const asked = restoredChatIds(many)
    expect(deadChatTabIds(many, asked)).toEqual([])
    expect(deadChatTabIds(many, asked.slice(1))).toEqual(['t0'])
  })

  it('closes nothing when every chat exists', () => {
    expect(deadChatTabIds(restored, ['live', 'gone', 'gone2'])).toEqual([])
    expect(deadChatTabIds(null, [])).toEqual([])
  })
})
