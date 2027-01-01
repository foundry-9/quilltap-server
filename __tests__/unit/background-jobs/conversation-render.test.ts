import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id'

const mockRenderConversationMarkdown = jest.fn()
const mockEnqueueEmbeddingGenerate = jest.fn()
const mockGetRepositories = jest.fn()
const mockFindChatById = jest.fn()
const mockFindCharacterById = jest.fn()
const mockGetMessages = jest.fn()
const mockGetMessageCount = jest.fn<(...args: any[]) => Promise<number>>()
const mockUpdateChat = jest.fn()
const mockUpsertChunk = jest.fn()
const mockFindChunksByChatId = jest.fn<(...args: any[]) => Promise<any[]>>()
const mockDeleteChunksForChat = jest.fn()
const mockFindWhisperTargets = jest.fn<(...args: any[]) => Promise<any[]>>()
const mockDeleteStatusByEntityIds = jest.fn()
const mockFindEmbeddingProfiles = jest.fn()
const mockLogger = {
  warn: jest.fn(),
  debug: jest.fn(),
  info: jest.fn(),
  error: jest.fn(),
}

jest.mock('@/lib/scriptorium/markdown-renderer', () => ({
  renderConversationMarkdown: (...args: unknown[]) => mockRenderConversationMarkdown(...args),
}))

jest.mock('@/lib/background-jobs/queue-service', () => ({
  enqueueEmbeddingGenerate: (...args: unknown[]) => mockEnqueueEmbeddingGenerate(...args),
}))

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: () => mockGetRepositories(),
}))

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => mockLogger,
}))

const {
  handleConversationRender,
} = require('@/lib/background-jobs/handlers/conversation-render') as typeof import('@/lib/background-jobs/handlers/conversation-render')

describe('conversation-render handler', () => {
  const job = {
    id: 'job-1',
    priority: 300,
    payload: {
      chatId: 'chat-1',
    },
  }

  beforeEach(() => {
    jest.clearAllMocks()
    mockFindChunksByChatId.mockResolvedValue([])
    mockFindWhisperTargets.mockResolvedValue([])
    mockGetMessageCount.mockResolvedValue(0)

    mockGetRepositories.mockReturnValue({
      disguiseTimeline: { findByChatId: async () => [] },
      chats: {
        findById: mockFindChatById,
        getMessages: mockGetMessages,
        getMessageCount: mockGetMessageCount,
        update: mockUpdateChat,
        findWhisperTargets: mockFindWhisperTargets,
      },
      characters: {
        findByIdRaw: mockFindCharacterById,
      },
      conversationChunks: {
        upsert: mockUpsertChunk,
        findByChatId: mockFindChunksByChatId,
        deleteByIdsForChat: mockDeleteChunksForChat,
      },
      embeddingStatus: {
        deleteByEntityIds: mockDeleteStatusByEntityIds,
      },
      embeddingProfiles: {
        findAll: mockFindEmbeddingProfiles,
      },
    })
  })

  it('returns early when the chat does not exist', async () => {
    mockFindChatById.mockResolvedValue(null)

    await handleConversationRender(job as any)

    expect(mockGetMessages).not.toHaveBeenCalled()
    expect(mockRenderConversationMarkdown).not.toHaveBeenCalled()
    expect(mockUpdateChat).not.toHaveBeenCalled()
  })

  it('returns early when there are no messages to render', async () => {
    mockFindChatById.mockResolvedValue({
      id: 'chat-1',
      title: 'Empty conversation',
      createdAt: '2026-04-01T00:00:00.000Z',
      updatedAt: '2026-04-02T00:00:00.000Z',
      messageCount: 0,
      participants: [],
    })
    mockGetMessages.mockResolvedValue([])

    await handleConversationRender(job as any)

    expect(mockRenderConversationMarkdown).not.toHaveBeenCalled()
    expect(mockUpdateChat).not.toHaveBeenCalled()
  })

  // #954: deleting a chat's last message left its text in the search chunks.
  describe('a chat with no messages left', () => {
    const leftWith = async (rows: number) => {
      mockGetMessageCount.mockResolvedValue(rows)
      mockFindChatById.mockResolvedValue({
        id: 'chat-1',
        title: 'Emptied conversation',
        createdAt: '2026-04-01T00:00:00.000Z',
        updatedAt: '2026-04-02T00:00:00.000Z',
        messageCount: 0,
        participants: [],
      })
      mockGetMessages.mockResolvedValue([])
      mockFindChunksByChatId.mockResolvedValue([
        { id: 'chunk-0', interchangeIndex: 0, content: 'The deleted line', embedding: [0.1] },
      ])
      await handleConversationRender(job as any)
    }

    it('loses the chunks an earlier render stored, with their status rows', async () => {
      await leftWith(0)
      expect(mockDeleteChunksForChat).toHaveBeenCalledWith('chat-1', ['chunk-0'])
      expect(mockDeleteStatusByEntityIds).toHaveBeenCalledWith('CONVERSATION_CHUNK', ['chunk-0'])
    })

    it('keeps them when the chat still has rows: the read failed', async () => {
      await leftWith(4)
      expect(mockDeleteChunksForChat).not.toHaveBeenCalled()
    })
  })

  it('renders, stores chunks (not the Markdown), and only enqueues missing embeddings by default', async () => {
    mockFindChatById.mockResolvedValue({
      id: 'chat-1',
      title: 'Rendered conversation',
      createdAt: '2026-04-01T00:00:00.000Z',
      updatedAt: '2026-04-02T00:00:00.000Z',
      messageCount: 2,
      participants: [
        { id: 'participant-1', characterId: 'character-1', controlledBy: 'assistant' },
        { id: 'participant-2', controlledBy: 'user' },
      ],
    })
    mockFindCharacterById.mockResolvedValue({ name: 'Ada' })
    mockGetMessages.mockResolvedValue([{ id: 'message-1' }, { id: 'message-2' }])
    mockRenderConversationMarkdown.mockReturnValue({
      markdown: '# Conversation',
      interchanges: [
        {
          index: 0,
          content: 'Chunk 0',
          participantNames: ['Ada'],
          messageIds: ['message-1'],
        },
        {
          index: 1,
          content: 'Chunk 1',
          participantNames: ['User'],
          messageIds: ['message-2'],
        },
      ],
    })
    mockFindEmbeddingProfiles.mockResolvedValue([{ id: 'profile-1', isDefault: true }])
    mockFindChunksByChatId.mockResolvedValue([
      { id: 'chunk-0', interchangeIndex: 0, content: 'Chunk 0', embedding: null },
      { id: 'chunk-1', interchangeIndex: 1, content: 'Chunk 1', embedding: [0.2] },
    ])

    await handleConversationRender(job as any)

    expect(mockRenderConversationMarkdown).toHaveBeenCalledTimes(1)
    const renderArgs = mockRenderConversationMarkdown.mock.calls[0]
    const characterNames = renderArgs[2] as Map<string, string>
    expect(characterNames.get('participant-1')).toBe('Ada')
    // A seat with no character is left for the renderer's own 'User' label.
    expect(characterNames.has('participant-2')).toBe(false)

    // The Markdown is rendered on demand now; only the chunks are stored.
    expect(mockUpdateChat).not.toHaveBeenCalled()
    expect(mockUpsertChunk).toHaveBeenCalledTimes(2)
    expect(mockEnqueueEmbeddingGenerate).toHaveBeenCalledTimes(1)
    expect(mockEnqueueEmbeddingGenerate).toHaveBeenCalledWith({
      entityType: 'CONVERSATION_CHUNK',
      entityId: 'chunk-0',
      chatId: 'chat-1',
      profileId: 'profile-1',
    }, { lane: 'indexing' })
  })

  it("queues a backfill render's chunk embeddings in backfill", async () => {
    mockFindChatById.mockResolvedValue({
      id: 'chat-1',
      title: 'Rendered conversation',
      createdAt: '2026-04-01T00:00:00.000Z',
      updatedAt: '2026-04-02T00:00:00.000Z',
      messageCount: 1,
      participants: [],
    })
    mockGetMessages.mockResolvedValue([{ id: 'message-1' }])
    mockRenderConversationMarkdown.mockReturnValue({
      markdown: '# Conversation',
      interchanges: [{ index: 0, content: 'Chunk 0', participantNames: ['Ada'], messageIds: ['message-1'] }],
    })
    mockFindEmbeddingProfiles.mockResolvedValue([{ id: 'profile-1', isDefault: true }])
    mockFindChunksByChatId.mockResolvedValue([])
    mockUpsertChunk.mockImplementation(async (input: any) => ({ ...input, id: 'chunk-0' }))

    await handleConversationRender({ ...job, priority: 100 } as any)

    expect(mockEnqueueEmbeddingGenerate).toHaveBeenCalledWith(
      expect.objectContaining({ entityType: 'CONVERSATION_CHUNK' }),
      { lane: 'backfill' },
    )
  })

  it('re-enqueues all chunk embeddings during a full reembed', async () => {
    mockFindChatById.mockResolvedValue({
      id: 'chat-1',
      title: 'Reembed conversation',
      createdAt: '2026-04-01T00:00:00.000Z',
      updatedAt: '2026-04-02T00:00:00.000Z',
      messageCount: 1,
      participants: [],
    })
    mockGetMessages.mockResolvedValue([{ id: 'message-1' }])
    mockRenderConversationMarkdown.mockReturnValue({
      markdown: '# Conversation',
      interchanges: [
        { index: 0, content: 'Chunk 0', participantNames: [], messageIds: ['message-1'] },
        { index: 1, content: 'Chunk 1', participantNames: [], messageIds: ['message-2'] },
      ],
    })
    mockFindEmbeddingProfiles.mockResolvedValue([{ id: 'profile-1', isDefault: true }])
    mockFindChunksByChatId.mockResolvedValue([
      { id: 'chunk-0', interchangeIndex: 0, content: 'Chunk 0', embedding: [0.1] },
      { id: 'chunk-1', interchangeIndex: 1, content: 'Chunk 1', embedding: [0.2] },
    ])

    await handleConversationRender({
      ...job,
      payload: {
        chatId: 'chat-1',
        fullReembed: true,
      },
    } as any)

    expect(mockEnqueueEmbeddingGenerate).toHaveBeenCalledTimes(2)
  })

  // Bug 248: in the job child the upsert is buffered, so a read after it still
  // sees the committed row. The decision must come from the row as it was.
  describe('decides re-embedding from the chunk as it was before the write (bug 248)', () => {
    const chat = {
      id: 'chat-1',
      title: 'Bug 248',
      createdAt: '2026-04-01T00:00:00.000Z',
      updatedAt: '2026-04-02T00:00:00.000Z',
      messageCount: 2,
      participants: [],
    }

    beforeEach(() => {
      mockFindChatById.mockResolvedValue(chat)
      mockGetMessages.mockResolvedValue([{ id: 'message-1' }, { id: 'message-2' }])
      mockFindEmbeddingProfiles.mockResolvedValue([{ id: 'profile-1', isDefault: true }])
      mockRenderConversationMarkdown.mockReturnValue({
        markdown: '# Conversation',
        interchanges: [
          { index: 0, content: 'Chunk 0', participantNames: [], messageIds: ['message-1'] },
          { index: 1, content: 'Chunk 1, now longer', participantNames: [], messageIds: ['message-2'] },
        ],
      })
    })

    it('queues a chunk whose content changed even though the read still shows its old vector', async () => {
      // A buffered write leaves the committed row in place: the old content
      // with its old vector, which the upsert is about to clear.
      mockFindChunksByChatId.mockResolvedValue([
        { id: 'chunk-0', interchangeIndex: 0, content: 'Chunk 0', embedding: [0.1] },
        { id: 'chunk-1', interchangeIndex: 1, content: 'Chunk 1', embedding: [0.2] },
      ])
      mockUpsertChunk.mockImplementation(async (input: any) => ({ ...input, id: 'synthetic-id' }))

      await handleConversationRender(job as any)

      expect(mockEnqueueEmbeddingGenerate).toHaveBeenCalledTimes(1)
      // The existing row's id, never the child's synthetic one.
      expect(mockEnqueueEmbeddingGenerate).toHaveBeenCalledWith({
        entityType: 'CONVERSATION_CHUNK',
        entityId: 'chunk-1',
        chatId: 'chat-1',
        profileId: 'profile-1',
      }, { lane: 'indexing' })
    })

    it('queues a brand-new chunk under the id the upsert handed back', async () => {
      // The child cannot read its own buffered create, so the new chunk is absent.
      mockFindChunksByChatId.mockResolvedValue([
        { id: 'chunk-0', interchangeIndex: 0, content: 'Chunk 0', embedding: [0.1] },
      ])
      mockUpsertChunk.mockImplementation(async (input: any) => ({ ...input, id: `new-${input.interchangeIndex}` }))

      await handleConversationRender(job as any)

      expect(mockEnqueueEmbeddingGenerate).toHaveBeenCalledTimes(1)
      expect(mockEnqueueEmbeddingGenerate).toHaveBeenCalledWith(expect.objectContaining({
        entityId: 'new-1',
      }), { lane: 'indexing' })
    })

    it('reads all committed chunks before buffering any upsert', async () => {
      const order: string[] = []
      mockFindChunksByChatId.mockImplementation(async () => { order.push('read'); return [] })
      mockFindWhisperTargets.mockImplementation(async () => { order.push('read'); return [] })
      mockUpsertChunk.mockImplementation(async (input: any) => { order.push('write'); return { ...input, id: 'x' } })

      await handleConversationRender(job as any)

      // Every read needs the committed snapshot. A chunk read after the first
      // write otherwise trips the child's table-wide warning.
      expect(order).toEqual(['read', 'read', 'write', 'write'])
    })

    it('stores no chunk made only of whispers, and keeps the next chunk at its own index (#699)', async () => {
      mockFindWhisperTargets.mockResolvedValue([
        { id: 'message-1', targetParticipantIds: ['participant-2'] },
        { id: 'message-2', targetParticipantIds: null },
      ])
      mockUpsertChunk.mockImplementation(async (input: any) => ({ ...input, id: `new-${input.interchangeIndex}` }))

      await handleConversationRender(job as any)

      expect(mockUpsertChunk).toHaveBeenCalledTimes(1)
      expect(mockUpsertChunk).toHaveBeenCalledWith(expect.objectContaining({ interchangeIndex: 1 }))
      expect(mockEnqueueEmbeddingGenerate).toHaveBeenCalledTimes(1)
      expect(mockEnqueueEmbeddingGenerate).toHaveBeenCalledWith(expect.objectContaining({ entityId: 'new-1' }), { lane: 'indexing' })
    })

    it('removes stored chunks this render no longer produces, with their status rows (#699)', async () => {
      mockFindWhisperTargets.mockResolvedValue([{ id: 'message-1', targetParticipantIds: ['participant-2'] }])
      mockFindChunksByChatId.mockResolvedValue([
        { id: 'chunk-0', interchangeIndex: 0, content: 'whispers only', embedding: null },
        { id: 'chunk-1', interchangeIndex: 1, content: 'Chunk 1', embedding: [0.2] },
        { id: 'chunk-2', interchangeIndex: 2, content: 'a tail from a longer render', embedding: [0.3] },
      ])
      mockUpsertChunk.mockImplementation(async (input: any) => ({ ...input, id: 'x' }))

      await handleConversationRender(job as any)

      expect(mockDeleteChunksForChat).toHaveBeenCalledWith('chat-1', ['chunk-0', 'chunk-2'])
      expect(mockDeleteStatusByEntityIds).toHaveBeenCalledWith('CONVERSATION_CHUNK', ['chunk-0', 'chunk-2'])
      expect(mockUpsertChunk).toHaveBeenCalledTimes(1)
    })

    it('deletes nothing when every stored chunk is still produced', async () => {
      mockFindChunksByChatId.mockResolvedValue([
        { id: 'chunk-0', interchangeIndex: 0, content: 'Chunk 0', embedding: [0.1] },
        { id: 'chunk-1', interchangeIndex: 1, content: 'Chunk 1', embedding: [0.2] },
      ])
      mockUpsertChunk.mockImplementation(async (input: any) => ({ ...input, id: 'x' }))

      await handleConversationRender(job as any)

      expect(mockDeleteChunksForChat).not.toHaveBeenCalled()
      expect(mockDeleteStatusByEntityIds).not.toHaveBeenCalled()
    })
  })
})
