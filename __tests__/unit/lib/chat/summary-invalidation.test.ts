/**
 * Phase 4: edit-aware summary invalidation hook tests.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals'

const findById = jest.fn<(...args: any[]) => any>()
const update = jest.fn<(...args: any[]) => any>()
const getMessages = jest.fn<(...args: any[]) => any>()
const deleteMessagesByIds = jest.fn<(...args: any[]) => any>()

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: () => ({
    chats: { findById, update, getMessages, deleteMessagesByIds },
  }),
}))

jest.mock('@/lib/logger', () => {
  const stub = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() }
  stub.child.mockReturnValue(stub)
  return { logger: stub }
})

const removeFromVaults = jest.fn<(...args: any[]) => any>()
jest.mock('@/lib/file-storage/conversation-summary-vault-bridge', () => ({
  writeConversationSummaryToVaults: jest.fn(),
  computeConversationStats: jest.fn(),
  removeConversationSummariesFromVaults: (...args: any[]) => removeFromVaults(...args),
}))

const {
  invalidateContextSummaryIfMessageCovered,
} = require('@/lib/chat/context-summary') as typeof import('@/lib/chat/context-summary')

function makeChat(overrides: any = {}) {
  return {
    id: 'chat-1',
    contextSummary: 'an existing summary',
    summaryAnchorMessageIds: ['m-1', 'm-2', 'm-3'],
    compactionGeneration: 5,
    lastSummaryTurn: 10,
    lastFullRebuildTurn: 0,
    participants: [
      { id: 'p-1', characterId: 'char-a' },
      { id: 'p-2', characterId: 'char-b' },
      { id: 'p-3', characterId: 'char-a' },
    ],
    ...overrides,
  }
}

describe('invalidateContextSummaryIfMessageCovered', () => {
  beforeEach(() => {
    findById.mockReset()
    update.mockReset()
    update.mockResolvedValue(undefined)
    getMessages.mockReset().mockResolvedValue([])
    deleteMessagesByIds.mockReset().mockResolvedValue(1)
    removeFromVaults.mockReset().mockResolvedValue(undefined)
  })

  it('returns false on empty messageIds without DB read', async () => {
    const r = await invalidateContextSummaryIfMessageCovered('chat-1', [])
    expect(r).toBe(false)
    expect(findById).not.toHaveBeenCalled()
  })

  it('returns false when chat has no summary', async () => {
    findById.mockResolvedValue(makeChat({ contextSummary: null }))
    const r = await invalidateContextSummaryIfMessageCovered('chat-1', ['m-1'])
    expect(r).toBe(false)
    expect(update).not.toHaveBeenCalled()
  })

  it('returns false when no anchor IDs are stored', async () => {
    findById.mockResolvedValue(makeChat({ summaryAnchorMessageIds: [] }))
    const r = await invalidateContextSummaryIfMessageCovered('chat-1', ['m-1'])
    expect(r).toBe(false)
    expect(update).not.toHaveBeenCalled()
  })

  it('returns false when changed message is not covered (typo on a fresh msg)', async () => {
    findById.mockResolvedValue(makeChat())
    const r = await invalidateContextSummaryIfMessageCovered('chat-1', ['m-99'])
    expect(r).toBe(false)
    expect(update).not.toHaveBeenCalled()
  })

  it('clears summary and bumps generation when changed message is covered', async () => {
    findById.mockResolvedValue(makeChat())
    const r = await invalidateContextSummaryIfMessageCovered('chat-1', ['m-2'])

    expect(r).toBe(true)
    expect(update).toHaveBeenCalledTimes(1)
    const [, updateData] = update.mock.calls[0]
    expect(updateData.contextSummary).toBeNull()
    expect(updateData.summaryAnchorMessageIds).toEqual([])
    expect(updateData.compactionGeneration).toBe(6) // 5 + 1
    expect(updateData.lastSummaryTurn).toBe(0)
    expect(updateData.lastFullRebuildTurn).toBe(0)
  })

  it('invalidates if any one of multiple changed IDs is covered', async () => {
    findById.mockResolvedValue(makeChat())
    const r = await invalidateContextSummaryIfMessageCovered('chat-1', ['m-99', 'm-3'])
    expect(r).toBe(true)
    expect(update).toHaveBeenCalledTimes(1)
  })

  it('takes the old summary’s whisper out of the chat, so no model reads it from there', async () => {
    findById.mockResolvedValue(makeChat())
    const whisper = (id: string, compactionGeneration: number) => ({
      type: 'message', id, role: 'ASSISTANT', systemSender: 'librarian', content: 'The story so far', summaryAnchor: { compactionGeneration },
    })
    getMessages.mockResolvedValue([
      whisper('w-5', 5),
      { type: 'message', id: 'other', role: 'ASSISTANT', systemSender: 'librarian', content: 'A document was opened.' },
      { type: 'message', id: 'm-2', role: 'ASSISTANT', content: 'A line.' },
    ])
    expect(await invalidateContextSummaryIfMessageCovered('chat-1', ['m-2'])).toBe(true)
    expect(deleteMessagesByIds).toHaveBeenCalledWith('chat-1', ['w-5'])
  })

  it('still clears the summary when its whisper cannot be taken out', async () => {
    findById.mockResolvedValue(makeChat())
    getMessages.mockRejectedValue(new Error('db error'))
    expect(await invalidateContextSummaryIfMessageCovered('chat-1', ['m-2'])).toBe(true)
    expect(update).toHaveBeenCalledTimes(1)
  })

  it('takes the old summary’s copy out of each participant’s vault once the row is cleared', async () => {
    findById.mockResolvedValue(makeChat())
    expect(await invalidateContextSummaryIfMessageCovered('chat-1', ['m-2'])).toBe(true)
    expect(removeFromVaults).toHaveBeenCalledTimes(1)
    expect(removeFromVaults).toHaveBeenCalledWith({
      chatId: 'chat-1',
      participantCharacterIds: ['char-a', 'char-b'],
    })
    expect(update.mock.invocationCallOrder[0]).toBeLessThan(removeFromVaults.mock.invocationCallOrder[0])
  })

  it('leaves the vaults alone when nothing is invalidated', async () => {
    findById.mockResolvedValue(makeChat())
    await invalidateContextSummaryIfMessageCovered('chat-1', ['m-99'])
    await invalidateContextSummaryIfMessageCovered('chat-1', [])
    findById.mockResolvedValue(makeChat({ contextSummary: null }))
    await invalidateContextSummaryIfMessageCovered('chat-1', ['m-1'])
    expect(removeFromVaults).not.toHaveBeenCalled()
  })

  it('leaves the vaults alone when the row could not be cleared', async () => {
    findById.mockResolvedValue(makeChat())
    update.mockRejectedValue(new Error('db error'))
    expect(await invalidateContextSummaryIfMessageCovered('chat-1', ['m-1'])).toBe(false)
    expect(removeFromVaults).not.toHaveBeenCalled()
  })

  it('still reports the invalidation when the vault copies cannot be removed', async () => {
    findById.mockResolvedValue(makeChat())
    removeFromVaults.mockRejectedValue(new Error('vault error'))
    expect(await invalidateContextSummaryIfMessageCovered('chat-1', ['m-2'])).toBe(true)
  })

  it('removes the vault copies even when the whisper cannot be taken out', async () => {
    findById.mockResolvedValue(makeChat())
    getMessages.mockRejectedValue(new Error('db error'))
    expect(await invalidateContextSummaryIfMessageCovered('chat-1', ['m-2'])).toBe(true)
    expect(removeFromVaults).toHaveBeenCalledTimes(1)
  })

  it('invalidates a chat that has no participants', async () => {
    findById.mockResolvedValue(makeChat({ participants: [] }))
    expect(await invalidateContextSummaryIfMessageCovered('chat-1', ['m-2'])).toBe(true)
    expect(removeFromVaults).not.toHaveBeenCalled()
  })

  it('survives findById failure without throwing', async () => {
    findById.mockRejectedValue(new Error('db error'))
    const r = await invalidateContextSummaryIfMessageCovered('chat-1', ['m-1'])
    expect(r).toBe(false)
  })
})
