/**
 * What a character may take from a chat it joined late, or came back to,
 * without "Include chat history in context" (#1024).
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'

const getMessages = jest.fn<(id: string) => Promise<unknown[]>>()
const removeCopies = jest.fn<(input: unknown) => Promise<void>>()
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: () => ({ chats: { getMessages } }) }))
jest.mock('@/lib/file-storage/conversation-summary-vault-bridge', () => ({
  writeConversationSummaryToVaults: jest.fn(),
  removeConversationSummariesFromVaults: (input: unknown) => removeCopies(input),
  computeConversationStats: jest.fn(),
}))

const { heardBySeat, summaryReaders } = require('@/lib/chat/context/seat-reach') as typeof import('@/lib/chat/context/seat-reach')
const { isSummaryWithheldFrom, withdrawUnreadableSummaryCopies } = require('@/lib/chat/summary-vault-copies') as typeof import('@/lib/chat/summary-vault-copies')

const t = (n: number) => `2026-12-01T10:0${n}:00.000Z`
const seat = (name: string, joined: number, extra: object = {}) =>
  ({ id: `p-${name}`, characterId: `c-${name}`, type: 'CHARACTER', status: 'active', hasHistoryAccess: false, createdAt: t(joined), ...extra })
const line = (id: string, minute: number, extra: object = {}) =>
  ({ type: 'message', id, role: 'USER', content: id, participantId: 'p-odalys', createdAt: t(minute), ...extra })
const host = (id: string, minute: number, name: string, toStatus: string) =>
  line(id, minute, { role: 'ASSISTANT', participantId: null, systemSender: 'host', hostEvent: { participantId: `p-${name}`, toStatus } })
const chatOf = (participants: object[], extra: object = {}) =>
  ({ id: 'chat', title: 'The Silver', participants, contextSummary: 'They planned a theft.', summaryAnchorMessageIds: ['plan'], ...extra }) as never
const heardIds = (chat: never, seatId: string, rows: object[]) =>
  (rows as { id: string }[]).filter(heardBySeat(chat, seatId, rows as never)).map(r => r.id)

const rows = [line('plan', 1), line('fact', 2, { isEstablishedFact: true }), line('tea', 5)]

beforeEach(() => {
  jest.clearAllMocks()
  getMessages.mockResolvedValue(rows)
  removeCopies.mockResolvedValue(undefined)
})

describe('summaryReaders', () => {
  it('withholds a summary of earlier events from a late joiner only', () => {
    const chat = chatOf([seat('odalys', 0), seat('bertram', 3, { hasHistoryAccess: true }), seat('winifred', 3)])
    expect(summaryReaders(chat, rows as never)).toEqual({ readers: ['c-odalys', 'c-bertram'], withheld: ['c-winifred'] })
  })

  it('gives a late joiner a summary that covers only what it heard', () => {
    const chat = chatOf([seat('odalys', 0), seat('winifred', 3)], { summaryAnchorMessageIds: ['tea'] })
    expect(summaryReaders(chat, rows as never).withheld).toEqual([])
  })

  it('leaves an imported chat alone, whose seats are all newer than its lines', () => {
    const chat = chatOf([seat('odalys', 9), seat('winifred', 9)])
    expect(summaryReaders(chat, rows as never).withheld).toEqual([])
    expect(heardIds(chat, 'p-winifred', rows)).toEqual(['plan', 'fact', 'tea'])
  })
})

describe('a seat that leaves', () => {
  const left = [line('plan', 1), host('bye', 3, 'winifred', 'removed'), line('tea', 5)]

  it('keeps its reach while it is gone', () => {
    const chat = chatOf([seat('odalys', 0), seat('winifred', 0, { status: 'removed' })])
    expect(summaryReaders(chat, left as never).withheld).toEqual([])
    expect(heardIds(chat, 'p-winifred', left)).toContain('plan')
  })

  it('begins at its return when it comes back without the history', () => {
    const back = [...left, host('hello', 6, 'winifred', 'active'), line('cake', 7)]
    const chat = chatOf([seat('odalys', 0), seat('winifred', 0)])
    expect(summaryReaders(chat, back as never).withheld).toEqual(['c-winifred'])
    expect(heardIds(chat, 'p-winifred', back)).toEqual(['hello', 'cake'])
  })

  it('loses a copy written while it was away', async () => {
    getMessages.mockResolvedValue(left)
    await withdrawUnreadableSummaryCopies(chatOf([seat('odalys', 0), seat('winifred', 0)]))
    expect(removeCopies).toHaveBeenCalledWith({ chatId: 'chat', participantCharacterIds: ['c-winifred'] })
  })
})

describe('isSummaryWithheldFrom', () => {
  const chat = chatOf([seat('odalys', 0), seat('bertram', 3, { hasHistoryAccess: true }), seat('winifred', 3)])

  it('asks by the character', async () => {
    expect(await isSummaryWithheldFrom(chat, 'c-winifred')).toBe(true)
    expect(await isSummaryWithheldFrom(chat, 'c-odalys')).toBe(false)
    expect(await isSummaryWithheldFrom(chat, 'c-bertram')).toBe(false)
  })

  it('withholds when the chat cannot be read', async () => {
    getMessages.mockRejectedValue(new Error('no'))
    expect(await isSummaryWithheldFrom(chat, 'c-odalys')).toBe(true)
  })
})
