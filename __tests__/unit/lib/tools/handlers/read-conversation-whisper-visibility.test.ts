/**
 * read_conversation reads a chat as the calling character's seat heard it.
 *
 * Real handler, real render-chat and real Markdown renderer; only the
 * repositories, speaker names, the scene ledger and the logger are stubbed.
 * A whisper the caller was no party to — the operator's aside to another
 * seat, that seat's targeted reply, the Commonplace Book's note to it — must
 * not reach the caller by the current chat, by another chat's id, or by a
 * closed scene's handle. Message numbers stay those of the whole chat, so an
 * annotation keyed by index still lands on the message it was written for.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'

const mockFindChatById = jest.fn()
const mockGetMessages = jest.fn()
const mockFindAnnotationsByChatId = jest.fn()
const mockResolveSceneStretch = jest.fn()

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: () => ({
    chats: { findById: mockFindChatById, getMessages: mockGetMessages },
    conversationAnnotations: { findByChatId: mockFindAnnotationsByChatId },
  }),
}))
jest.mock('@/lib/chat/speaker-names', () => ({
  ...(jest.requireActual('@/lib/chat/speaker-names') as object),
  loadSpeakerNames: async () => new Map([['p-ada', 'Ada'], ['p-basil', 'Basil'], ['p-op', 'Operator']]),
}))
jest.mock('@/lib/scene-close/resolve', () => ({
  resolveSceneStretch: (...args: unknown[]) => mockResolveSceneStretch(...args),
}))
jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({ warn: jest.fn(), debug: jest.fn(), info: jest.fn(), error: jest.fn() }),
}))

const { executeReadConversationTool } = require('@/lib/tools/handlers/read-conversation-handler') as typeof import('@/lib/tools/handlers/read-conversation-handler')

const t = (n: number) => `2026-12-01T10:0${n}:00.000Z`
const events = [
  { id: 'm1', type: 'message', role: 'USER', content: 'Good evening, both.', participantId: 'p-op', createdAt: t(1) },
  { id: 'm2', type: 'message', role: 'USER', content: 'SECRET-OP-TO-BASIL', participantId: 'p-op', targetParticipantIds: ['p-basil'], createdAt: t(2) },
  { id: 'm3', type: 'message', role: 'ASSISTANT', content: 'SECRET-BASIL-REPLY', participantId: 'p-basil', targetParticipantIds: ['p-op'], createdAt: t(3) },
  { id: 'm4', type: 'message', role: 'ASSISTANT', content: 'SECRET-COMMONPLACE-FOR-BASIL', participantId: null, systemSender: 'commonplaceBook', targetParticipantIds: ['p-basil'], createdAt: t(4) },
  { id: 'm5', type: 'message', role: 'ASSISTANT', content: 'Ada says hello.', participantId: 'p-ada', createdAt: t(5) },
]
const SECRETS = ['SECRET-OP-TO-BASIL', 'SECRET-BASIL-REPLY', 'SECRET-COMMONPLACE-FOR-BASIL']

const chat = {
  id: 'chat-1', title: 'Parlour', createdAt: t(0), updatedAt: t(5),
  participants: [
    { id: 'p-ada', characterId: 'char-ada', type: 'CHARACTER' },
    { id: 'p-basil', characterId: 'char-basil', type: 'CHARACTER' },
    { id: 'p-op', type: 'PERSONA' },
  ],
}

async function read(input: Record<string, unknown>, characterId?: string, chatId = 'chat-1') {
  const result = await executeReadConversationTool(input, { userId: 'u', chatId, characterId })
  if (!result.success || !result.markdown) throw new Error(JSON.stringify(result))
  return result
}

describe('read_conversation whisper visibility', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockFindChatById.mockResolvedValue(chat)
    mockGetMessages.mockResolvedValue(events)
    mockFindAnnotationsByChatId.mockResolvedValue([])
  })

  it('hides whispers another seat sent or received from a character reading the current chat', async () => {
    const result = await read({}, 'char-ada')
    expect(result.markdown).toContain('Good evening, both.')
    expect(result.markdown).toContain('Ada says hello.')
    for (const secret of SECRETS) expect(result.markdown).not.toContain(secret)
    expect(result.messageCount).toBe(2)
    expect(result.markdown).toContain('- Message Count: 2')
  })

  it('hides them when the chat is named by conversationId', async () => {
    const result = await read({ conversationId: 'chat-1' }, 'char-ada', 'chat-other')
    for (const secret of SECRETS) expect(result.markdown).not.toContain(secret)
    expect(result.markdown).toContain('Ada says hello.')
  })

  it('hides them when the chat is reached through a closed scene', async () => {
    mockResolveSceneStretch.mockResolvedValue({ chatId: 'chat-1', messageIds: new Set(events.map((e) => e.id)) })
    const result = await read({ scene: 'scene-handle' }, 'char-ada', 'chat-other')
    for (const secret of SECRETS) expect(result.markdown).not.toContain(secret)
    expect(result.markdown).toContain('Ada says hello.')
  })

  it('shows a seat the whispers it took part in', async () => {
    const result = await read({}, 'char-basil')
    for (const secret of SECRETS) expect(result.markdown).toContain(secret)
  })

  it('keeps whole-chat message numbers, so annotations land on their own message', async () => {
    mockFindAnnotationsByChatId.mockResolvedValue([
      { messageIndex: 2, characterName: 'Basil', content: 'NOTE-ON-BASIL-WHISPER' },
      { messageIndex: 4, characterName: 'Ada', content: 'NOTE-ON-ADA-LINE' },
    ])
    const result = await read({}, 'char-ada')
    expect(result.markdown).toContain('### Message 4 (Ada)')
    expect(result.markdown).toContain('NOTE-ON-ADA-LINE')
    expect(result.markdown).not.toContain('NOTE-ON-BASIL-WHISPER')
  })

  it('gives the operator (no calling character) the whole chat', async () => {
    const result = await read({})
    for (const secret of SECRETS) expect(result.markdown).toContain(secret)
    expect(result.messageCount).toBe(5)
  })
})
