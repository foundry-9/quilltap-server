/**
 * A conversation chunk is embedded from the room's view, never from a whisper
 * (#698).
 *
 * The stored chunk text is the operator's view, whispers included, and stays
 * so. The embedding job — the one door every chunk embed passes through,
 * whether a render, a profile reindex or the cold-chunk re-embed queued it —
 * embeds only the chunk's untargeted messages. Real handler, real
 * chunk-embedding-text, real render-chat and Markdown renderer; the
 * repositories, speaker names, embedding provider and loggers are stubbed.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})
jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({ warn: jest.fn(), debug: jest.fn(), info: jest.fn(), error: jest.fn() }),
}))
jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))
jest.mock('@/lib/chat/speaker-names', () => ({
  ...(jest.requireActual('@/lib/chat/speaker-names') as object),
  loadSpeakerNames: async () => new Map([['p-ada', 'Ada'], ['p-basil', 'Basil'], ['p-op', 'Operator']]),
}))
jest.mock('@/lib/embedding/embedding-service', () => ({
  generateEmbeddingForUser: jest.fn(),
  averageEmbeddings: jest.fn(),
  EMBEDDING_MAX_CHARS: 128 * 1024,
}))
jest.mock('@/lib/memory/index-store', () => ({
  memoryIndex: { upsert: jest.fn() },
  embeddingTextFor: jest.fn(),
  lexicalEmbeddingTextFor: jest.fn(),
}))
jest.mock('@/lib/database/backends/sqlite/mount-index-guard', () => ({
  requireMountIndexDb: jest.fn(() => ({})),
}))

import { handleEmbeddingGenerate } from '@/lib/background-jobs/handlers/embedding-generate'
import { getRepositories } from '@/lib/repositories/factory'
import { generateEmbeddingForUser } from '@/lib/embedding/embedding-service'
import { embeddedTextHash } from '@/lib/embedding/embedded-text-hash'
import { renderConversationMarkdown } from '@/lib/scriptorium/markdown-renderer'
import type { BackgroundJob } from '@/lib/schemas/types'

const mockGetRepositories = getRepositories as jest.MockedFunction<typeof getRepositories>
const mockEmbed = generateEmbeddingForUser as jest.MockedFunction<typeof generateEmbeddingForUser>

const t = (n: number) => `2026-12-01T10:0${n}:00.000Z`
const events = [
  { id: 'm1', type: 'message', role: 'USER', content: 'Shall we discuss the garden party?', participantId: 'p-op', createdAt: t(1) },
  { id: 'm2', type: 'message', role: 'ASSISTANT', content: 'Ada approves of the lilies.', participantId: 'p-ada', createdAt: t(2) },
  { id: 'm3', type: 'message', role: 'ASSISTANT', content: 'SECRET-TO-BASIL about the ruby necklace', participantId: 'p-ada', targetParticipantIds: ['p-basil'], createdAt: t(3) },
  { id: 'm4', type: 'message', role: 'USER', content: 'SECRET-OP-ASIDE to Basil', participantId: 'p-op', targetParticipantIds: ['p-basil'], createdAt: t(4) },
  { id: 'm5', type: 'message', role: 'ASSISTANT', content: 'SECRET-BASIL-REPLY', participantId: 'p-basil', targetParticipantIds: ['p-op'], createdAt: t(5) },
  { id: 'm6', type: 'message', role: 'USER', content: 'And the weather?', participantId: 'p-op', createdAt: t(6) },
  { id: 'm7', type: 'message', role: 'ASSISTANT', content: 'Ada mentions rain.', participantId: 'p-ada', createdAt: t(7) },
]

const chat = {
  id: 'chat-1', title: 'Parlour', createdAt: t(0), updatedAt: t(7),
  participants: [
    { id: 'p-ada', characterId: 'char-ada', type: 'CHARACTER' },
    { id: 'p-basil', characterId: 'char-basil', type: 'CHARACTER' },
    { id: 'p-op', type: 'PERSONA' },
  ],
}

/** The stored chunks exactly as the render job writes them: the operator's view. */
const stored = renderConversationMarkdown(
  events as never,
  chat.participants as never,
  new Map([['p-ada', 'Ada'], ['p-basil', 'Basil'], ['p-op', 'Operator']]),
).interchanges

function storedChunk(index: number, embedding: Float32Array | null = null) {
  const ic = stored[index]
  return {
    id: `chunk-${index}`, chatId: 'chat-1', interchangeIndex: ic.index,
    content: ic.content, participantNames: ic.participantNames, messageIds: ic.messageIds,
    embedding,
  }
}

function makeJob(chunkId: string): BackgroundJob {
  return {
    id: 'job-1', type: 'EMBEDDING_GENERATE', status: 'pending',
    payload: { entityType: 'CONVERSATION_CHUNK', entityId: chunkId, chatId: 'chat-1', profileId: 'profile-1' },
    priority: 0, attempts: 0, maxAttempts: 3,
    createdAt: t(0), updatedAt: t(0),
  } as unknown as BackgroundJob
}

function makeRepos(chunk: ReturnType<typeof storedChunk>) {
  return {
    embeddingProfiles: { findById: jest.fn().mockResolvedValue({ id: 'profile-1', provider: 'OPENAI', apiKeyId: 'key-1' }) },
    connections: { findApiKeyById: jest.fn().mockResolvedValue({ id: 'key-1', key_value: 'sk-test' }) },
    tfidfVocabularies: { findByProfileId: jest.fn().mockResolvedValue(null) },
    backgroundJobs: { create: jest.fn(), findAbsorbers: jest.fn().mockResolvedValue([]) },
    embeddingStatus: {
      markAsEmbedded: jest.fn().mockResolvedValue(undefined),
      markAsFailed: jest.fn().mockResolvedValue(undefined),
    },
    conversationChunks: {
      findById: jest.fn().mockResolvedValue(chunk),
      updateEmbedding: jest.fn().mockResolvedValue(true),
      clearEmbedding: jest.fn().mockResolvedValue(true),
      upsert: jest.fn(),
    },
    chats: {
      findById: jest.fn().mockResolvedValue(chat),
      getMessages: jest.fn().mockResolvedValue(events),
      findWhisperTargets: jest.fn(async (_chatId: string, ids: readonly string[]) =>
        events
          .filter(e => ids.includes(e.id) && e.targetParticipantIds !== undefined)
          .map(e => ({ id: e.id, targetParticipantIds: e.targetParticipantIds ?? null }))),
    },
  }
}

const SECRETS = ['SECRET-TO-BASIL', 'ruby necklace', 'SECRET-OP-ASIDE', 'SECRET-BASIL-REPLY']

beforeEach(() => {
  jest.clearAllMocks()
  mockEmbed.mockResolvedValue({ embedding: new Float32Array([0.5, 0.5]), model: 'm', dimensions: 2, provider: 'TEST' } as never)
})

describe('conversation chunk embedding — the room\'s view (#698)', () => {
  it('the stored chunks are the operator\'s view: whispers are in them', () => {
    expect(stored[0].content).toContain('SECRET-TO-BASIL')
    expect(stored[1].content).toContain('SECRET-OP-ASIDE')
  })

  it('embeds a chunk holding a whisper from text without it, and leaves the stored text alone', async () => {
    const chunk = storedChunk(0)
    const repos = makeRepos(chunk)
    mockGetRepositories.mockReturnValue(repos as never)

    await handleEmbeddingGenerate(makeJob('chunk-0'))

    expect(mockEmbed).toHaveBeenCalledTimes(1)
    const embedded = mockEmbed.mock.calls[0][0] as string
    expect(embedded).toContain('Shall we discuss the garden party?')
    expect(embedded).toContain('Ada approves of the lilies.')
    for (const secret of SECRETS) expect(embedded).not.toContain(secret)
    // Message numbers stay the whole chat's.
    expect(embedded).toContain('### Message 1 (Ada)')

    // The vector lands against the stored text, which nothing rewrote.
    expect(repos.conversationChunks.updateEmbedding).toHaveBeenCalledWith(
      'chunk-0', expect.any(Float32Array), { expectedTextHash: embeddedTextHash(chunk.content) },
    )
    expect(repos.conversationChunks.upsert).not.toHaveBeenCalled()
    expect(chunk.content).toBe(stored[0].content)
    expect(repos.embeddingStatus.markAsEmbedded).toHaveBeenCalledWith('CONVERSATION_CHUNK', 'chunk-0', 'profile-1')
  })

  it('re-embeds a chunk that already carries a vector (a reindex) from the room\'s view too', async () => {
    const chunk = storedChunk(0, new Float32Array([0.9, 0.1]))
    const repos = makeRepos(chunk)
    mockGetRepositories.mockReturnValue(repos as never)

    await handleEmbeddingGenerate(makeJob('chunk-0'))

    const embedded = mockEmbed.mock.calls[0][0] as string
    expect(embedded).not.toBe(chunk.content)
    for (const secret of SECRETS) expect(embedded).not.toContain(secret)
    expect(repos.conversationChunks.clearEmbedding).not.toHaveBeenCalled()
  })

  it('embeds a chunk with no whisper from its stored text, without rendering the chat', async () => {
    const chunk = storedChunk(2)
    const repos = makeRepos(chunk)
    mockGetRepositories.mockReturnValue(repos as never)

    await handleEmbeddingGenerate(makeJob('chunk-2'))

    expect(mockEmbed.mock.calls[0][0]).toBe(chunk.content)
    expect(repos.chats.getMessages).not.toHaveBeenCalled()
    expect(repos.chats.findWhisperTargets).toHaveBeenCalledWith('chat-1', chunk.messageIds)
  })

  it('gives a chunk of nothing but whispers no embedding, dropping the vector it had', async () => {
    const chunk = storedChunk(1, new Float32Array([0.9, 0.1]))
    expect(chunk.messageIds).toEqual(['m4', 'm5'])
    const repos = makeRepos(chunk)
    mockGetRepositories.mockReturnValue(repos as never)

    await expect(handleEmbeddingGenerate(makeJob('chunk-1'))).resolves.toBeUndefined()

    expect(mockEmbed).not.toHaveBeenCalled()
    expect(repos.conversationChunks.clearEmbedding).toHaveBeenCalledWith(
      'chunk-1', { expectedTextHash: embeddedTextHash(chunk.content) },
    )
    expect(repos.conversationChunks.updateEmbedding).not.toHaveBeenCalled()
    expect(repos.embeddingStatus.markAsFailed).toHaveBeenCalledWith(
      'CONVERSATION_CHUNK', 'chunk-1', 'profile-1', expect.stringContaining('Empty input'),
    )
  })
})
