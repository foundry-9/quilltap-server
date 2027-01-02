import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals'

const mockGetCachedCompression = jest.fn()
const mockInvalidateCompressionCache = jest.fn()
const mockExtractMemorySearchKeywords = jest.fn()
const mockStripToolArtifacts = jest.fn((s: string) => s)
const mockSearchRecall = jest.fn()
const mockEmbed = jest.fn()
const mockResolveUncensoredCheapLLMSelection = jest.fn()

const mockSafeEnqueue = jest.fn((_controller: unknown, _chunk: unknown) => true)
const mockEncodeStatusEvent = jest.fn((_encoder: TextEncoder, payload: unknown) => ({ status: payload }))
const mockEncodeKeepAlive = jest.fn((_encoder: TextEncoder) => ({ keepAlive: true }))

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: jest.fn(() => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  })),
}))

jest.mock('@/lib/services/chat-message/streaming.service', () => ({
  safeEnqueue: (controller: unknown, chunk: unknown) => mockSafeEnqueue(controller, chunk),
  encodeStatusEvent: (encoder: TextEncoder, payload: unknown) => mockEncodeStatusEvent(encoder, payload),
  encodeKeepAlive: (encoder: TextEncoder) => mockEncodeKeepAlive(encoder),
}))

jest.mock('@/lib/services/chat-message/compression-cache.service', () => ({
  getCachedCompression: (...args: any[]) => mockGetCachedCompression(...args),
  invalidateCompressionCache: (...args: any[]) => mockInvalidateCompressionCache(...args),
}))

jest.mock('@/lib/memory/cheap-llm-tasks', () => ({
  ...(jest.requireActual('@/lib/memory/cheap-llm-tasks') as object),
  extractMemorySearchKeywords: (...args: any[]) => mockExtractMemorySearchKeywords(...args),
  stripToolArtifacts: (s: string) => mockStripToolArtifacts(s),
}))

jest.mock('@/lib/chat/speaker-names', () => ({
  loadSpeakerNames: jest.fn(async () => new Map([['p-char', 'Alice']])),
}))

jest.mock('@/lib/memory/recall/search', () => ({
  searchRecall: (...args: any[]) => mockSearchRecall(...args),
}))

jest.mock('@/lib/embedding/embedding-service', () => ({
  generateEmbeddingForUser: (...args: any[]) => mockEmbed(...args),
}))

jest.mock('@/lib/llm/cheap-llm', () => ({
  resolveUncensoredCheapLLMSelection: (...args: any[]) => mockResolveUncensoredCheapLLMSelection(...args),
}))

const { resolveConciergeSettings } = jest.requireActual('@/lib/concierge/resolver') as typeof import('@/lib/concierge/resolver')

const {
  runPreContextPreCompute,
} = require('@/lib/services/chat-message/pre-compute.service') as typeof import('@/lib/services/chat-message/pre-compute.service')

const baseChat = { id: 'chat-1', isDangerousChat: false, participants: [] } as any
const baseCharacter = { id: 'char-1', name: 'Alice' } as any
const baseConciergePolicy = resolveConciergeSettings({ conciergeSettings: { enabled: false } } as any)
const baseCheapLLM = { provider: 'OPENAI', modelName: 'gpt-4.1-mini' } as any

const line = (content: string, role: 'USER' | 'ASSISTANT', participantId: string | null, more: object = {}) =>
  ({ type: 'message', id: content, role, content, participantId, createdAt: '2026-11-01T00:00:00.000Z', ...more }) as any

function baseOptions(overrides: Partial<Parameters<typeof runPreContextPreCompute>[0]> = {}) {
  return {
    chatId: 'chat-1',
    userId: 'user-1',
    chat: baseChat,
    character: baseCharacter,
    characterParticipant: { id: 'p-char', hasHistoryAccess: true, createdAt: '2026-11-01T00:00:00.000Z' },
    isMultiCharacter: false,
    participantCharacters: undefined,
    isContinueMode: false,
    content: '',
    existingMessages: [],
    compressionEnabled: false,
    bypassCompression: false,
    cheapLLMSelection: null,
    conciergePolicy: baseConciergePolicy,
    allProfiles: [],
    controller: { enqueue: jest.fn() } as any,
    encoder: new TextEncoder(),
    ...overrides,
  }
}

describe('pre-compute.service', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    ;(mockSearchRecall as jest.Mock).mockResolvedValue({ candidates: [], strategy: 'vector', trace: [] })
    ;(mockEmbed as jest.Mock).mockResolvedValue({ embedding: new Float32Array([1, 0]), provider: 'OPENAI', model: 'm', dimensions: 2 })
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  describe('compressionTask', () => {
    it('returns the cached compression result when compression is enabled and the cache hits', async () => {
      const cached = { result: { compressionDetails: { totalSavings: 123 } }, cachedMessageCount: 4, isFallback: false }
      ;(mockGetCachedCompression as jest.Mock).mockResolvedValue(cached)

      const result = await runPreContextPreCompute(baseOptions({
        compressionEnabled: true,
        existingMessages: [line('x', 'USER', 'p-user'), line('y', 'ASSISTANT', 'p-char')],
      }))

      expect(mockGetCachedCompression).toHaveBeenCalledWith('chat-1', [expect.objectContaining({ role: 'user', content: 'x' }), expect.objectContaining({ role: 'assistant' })], '6:all', undefined)
      expect(result.cachedCompressionResponse).toBe(cached)
    })

    it('passes the participantId to the cache lookup in multi-character chats', async () => {
      ;(mockGetCachedCompression as jest.Mock).mockResolvedValue(undefined)
  
      await runPreContextPreCompute(baseOptions({
        compressionEnabled: true,
        isMultiCharacter: true,
      }))

      expect(mockGetCachedCompression).toHaveBeenCalledWith('chat-1', [], '6:all', 'p-char')
    })

    it('invalidates the cache and returns undefined when bypassCompression is true', async () => {
      const result = await runPreContextPreCompute(baseOptions({
        compressionEnabled: false,
        bypassCompression: true,
      }))

      expect(mockInvalidateCompressionCache).toHaveBeenCalledWith('chat-1')
      expect(mockGetCachedCompression).not.toHaveBeenCalled()
      expect(result.cachedCompressionResponse).toBeUndefined()
    })

    it('returns undefined and skips the cache call when compression is disabled', async () => {
      const result = await runPreContextPreCompute(baseOptions({
        compressionEnabled: false,
        bypassCompression: false,
      }))

      expect(mockGetCachedCompression).not.toHaveBeenCalled()
      expect(mockInvalidateCompressionCache).not.toHaveBeenCalled()
      expect(result.cachedCompressionResponse).toBeUndefined()
    })
  })

  describe('proactiveRecallTask', () => {
    it('returns undefined when no cheap LLM is selected', async () => {
      const result = await runPreContextPreCompute(baseOptions({ cheapLLMSelection: null }))
      expect(result.preRecall).toBeUndefined()
      expect(mockExtractMemorySearchKeywords).not.toHaveBeenCalled()
    })

    it('returns undefined when the character has never spoken (no prior ASSISTANT msg from them)', async () => {
      const result = await runPreContextPreCompute(baseOptions({
        cheapLLMSelection: baseCheapLLM,
        existingMessages: [
          { type: 'message', role: 'USER', content: 'hi', participantId: 'p-user' } as any,
        ],
      }))
      expect(result.preRecall).toBeUndefined()
      expect(mockExtractMemorySearchKeywords).not.toHaveBeenCalled()
    })

    it('extracts keywords from messages since the character last spoke, then searches memories', async () => {
      ;(mockExtractMemorySearchKeywords as jest.Mock).mockResolvedValue({
        success: true,
        result: { keywords: ['ship', 'storm'], temporal: 'present', context: 'history' },
      })
      ;(mockSearchRecall as jest.Mock).mockResolvedValue({ candidates: [
        { id: 'm1', content: 'memory 1', importance: 0.6 },
        { id: 'm2', content: 'memory 2', importance: 0.5 },
      ], strategy: 'vector', trace: [] })

      const result = await runPreContextPreCompute(baseOptions({
        cheapLLMSelection: baseCheapLLM,
        content: 'a fresh user line',
        presentAboutCharacterIds: ['char-1', 'char-2'],
        existingMessages: [
          { type: 'message', role: 'ASSISTANT', content: 'past line', participantId: 'p-char' } as any,
          { type: 'message', role: 'USER', content: 'a new question', participantId: 'p-user' } as any,
        ],
      }))

      expect(mockExtractMemorySearchKeywords).toHaveBeenCalledTimes(1)
      const callArgs = mockExtractMemorySearchKeywords.mock.calls[0] as unknown[]
      const sentMessages = callArgs[0] as Array<{ role: string; content: string }>
      expect(sentMessages.map(m => m.content)).toEqual(['a new question', 'a fresh user line'])
      // Lines keep their seats and the resolved names ride along, so the
      // transcript is labelled by speaker, never by role.
      expect((sentMessages[0] as { participantId?: string }).participantId).toBe('p-user')
      expect(callArgs[8]).toEqual(new Map([['p-char', 'Alice']]))

      // The distilled keywords drive the embedding query, and the turn-level
      // guess + present-character set + scope policy ride along in recallContext.
      expect(mockSearchRecall).toHaveBeenCalledWith(
        'char-1',
        expect.objectContaining({ text: 'ship storm' }),
        expect.objectContaining({
          recallContext: expect.objectContaining({
            scopePolicy: 'down-weight',
            turnContext: 'history',
            turnTemporal: 'present',
            presentAboutCharacterIds: ['char-1', 'char-2'],
            expandRelated: false,
          }),
        }),
        expect.anything(),
        'head',
      )
      expect(result.preRecall?.candidates).toHaveLength(2)
      // The query was embedded once, here, for the whole turn.
      expect(mockEmbed).toHaveBeenCalledTimes(1)
      expect(result.preRecall?.query.embedding).not.toBeNull()
    })

    it('forwards a resolved time window even when the turn is not retrospective', async () => {
      // The deterministic day-reference resolver can hand back a window on a
      // turn the classifier still calls non-retrospective (and vice versa).
      // The window must ride along regardless — the score stage's
      // two-stage filter makes it starvation-safe — while the multi-probe
      // block stays gated on the flag.
      const timeRange = { from: '2026-07-28T05:00:00.000Z', to: '2026-07-29T02:44:00.000Z' }
      ;(mockExtractMemorySearchKeywords as jest.Mock).mockResolvedValue({
        success: true,
        result: {
          keywords: ['mission'],
          paraphrase: 'Charlie is asking how the mission went.',
          retrospective: false,
          timeRange,
          entities: ['Constantinople'],
        },
      })
      await runPreContextPreCompute(baseOptions({
        cheapLLMSelection: baseCheapLLM,
        existingMessages: [
          { type: 'message', role: 'ASSISTANT', content: 'past', participantId: 'p-char' } as any,
          { type: 'message', role: 'USER', content: 'the mission today?', participantId: 'p-user' } as any,
        ],
      }))

      expect(mockSearchRecall).toHaveBeenCalledWith(
        'char-1',
        expect.objectContaining({
          text: 'Charlie is asking how the mission went.',
          window: timeRange,
          probes: [],
          anchors: ['Constantinople'],
        }),
        expect.objectContaining({
          recallContext: expect.objectContaining({
            turnRetrospective: false,
            currentChatId: 'chat-1',
            nowMs: expect.any(Number),
          }),
        }),
        expect.anything(),
        'head',
      )
    })

    it('hands back the query and its one embedding, for reuse by every pool of the turn', async () => {
      const vector = new Float32Array([0.25, 0.5, 0.25])
      mockEmbed.mockResolvedValue({ embedding: vector, provider: 'OPENAI', model: 'm', dimensions: 3 })
      ;(mockExtractMemorySearchKeywords as jest.Mock).mockResolvedValue({
        success: true,
        result: { keywords: ['storm'], paraphrase: 'They are talking about the storm.' },
      })

      const result = await runPreContextPreCompute(baseOptions({
        cheapLLMSelection: baseCheapLLM,
        content: 'and then the storm hit',
        existingMessages: [
          { type: 'message', role: 'ASSISTANT', content: 'past', participantId: 'p-char' } as any,
        ],
      }))

      expect(result.preRecall?.query.text).toBe('They are talking about the storm.')
      expect(result.preRecall?.query.embedding?.embedding).toBe(vector)
    })

    it('still hands back the query when the search finds no memories', async () => {
      ;(mockExtractMemorySearchKeywords as jest.Mock).mockResolvedValue({
        success: true,
        result: { keywords: ['storm'], paraphrase: 'They are talking about the storm.' },
      })

      const result = await runPreContextPreCompute(baseOptions({
        cheapLLMSelection: baseCheapLLM,
        content: 'and then the storm hit',
        existingMessages: [
          { type: 'message', role: 'ASSISTANT', content: 'past', participantId: 'p-char' } as any,
        ],
      }))

      expect(result.preRecall?.candidates).toEqual([])
      expect(result.preRecall?.query.text).toBe('They are talking about the storm.')
    })

    it('carries no window when none was resolved', async () => {
      ;(mockExtractMemorySearchKeywords as jest.Mock).mockResolvedValue({
        success: true,
        result: { keywords: ['mission'], retrospective: false, timeRange: null },
      })
      await runPreContextPreCompute(baseOptions({
        cheapLLMSelection: baseCheapLLM,
        existingMessages: [
          { type: 'message', role: 'ASSISTANT', content: 'past', participantId: 'p-char' } as any,
          { type: 'message', role: 'USER', content: 'q', participantId: 'p-user' } as any,
        ],
      }))

      expect(mockSearchRecall).toHaveBeenCalledWith(
        'char-1',
        expect.objectContaining({ text: 'mission', window: null }),
        expect.anything(),
        expect.anything(),
        'head',
      )
    })

    it('routes through the uncensored cheap-LLM selection in Unmoderated chats', async () => {
      const uncensored = { provider: 'LOCAL', modelName: 'unc' } as any
      ;(mockResolveUncensoredCheapLLMSelection as jest.Mock).mockReturnValue(uncensored)
      ;(mockExtractMemorySearchKeywords as jest.Mock).mockResolvedValue({ success: false })

      await runPreContextPreCompute(baseOptions({
        chat: { ...baseChat, conciergeMode: 'unmoderated' } as any,
        cheapLLMSelection: baseCheapLLM,
        existingMessages: [
          { type: 'message', role: 'ASSISTANT', content: 'past', participantId: 'p-char' } as any,
          { type: 'message', role: 'USER', content: 'follow-up', participantId: 'p-user' } as any,
        ],
      }))

      expect(mockResolveUncensoredCheapLLMSelection).toHaveBeenCalledWith(baseCheapLLM, true, baseConciergePolicy, [])
      const callArgs = mockExtractMemorySearchKeywords.mock.calls[0] as unknown[]
      expect(callArgs[2]).toBe(uncensored)
    })

    it('returns undefined when keyword extraction fails', async () => {
      ;(mockExtractMemorySearchKeywords as jest.Mock).mockResolvedValue({ success: false, result: null })

      const result = await runPreContextPreCompute(baseOptions({
        cheapLLMSelection: baseCheapLLM,
        existingMessages: [
          { type: 'message', role: 'ASSISTANT', content: 'past', participantId: 'p-char' } as any,
          { type: 'message', role: 'USER', content: 'q', participantId: 'p-user' } as any,
        ],
      }))

      expect(result.preRecall).toBeUndefined()
      expect(mockSearchRecall).not.toHaveBeenCalled()
    })

    it('keeps the query, with no candidates, when the search throws', async () => {
      ;(mockExtractMemorySearchKeywords as jest.Mock).mockResolvedValue({ success: true, result: { keywords: ['k'] } })
      ;(mockSearchRecall as jest.Mock).mockRejectedValue(new Error('search broke'))

      const result = await runPreContextPreCompute(baseOptions({
        cheapLLMSelection: baseCheapLLM,
        existingMessages: [
          { type: 'message', role: 'ASSISTANT', content: 'past', participantId: 'p-char' } as any,
          { type: 'message', role: 'USER', content: 'q', participantId: 'p-user' } as any,
        ],
      }))

      expect(result.preRecall?.candidates).toEqual([])
      expect(result.preRecall?.query.text).toBe('k')
    })

    it('returns the whole proactive pool so archive overlap cannot starve the head', async () => {
      ;(mockExtractMemorySearchKeywords as jest.Mock).mockResolvedValue({ success: true, result: { keywords: ['k'] } })
      const many = Array.from({ length: 90 }, (_, i) => ({ id: `m${i}`, content: `c${i}`, importance: 0.5 }))
      ;(mockSearchRecall as jest.Mock).mockResolvedValue({ candidates: many, strategy: 'vector', trace: [] })

      const result = await runPreContextPreCompute(baseOptions({
        cheapLLMSelection: baseCheapLLM,
        existingMessages: [
          { type: 'message', role: 'ASSISTANT', content: 'past', participantId: 'p-char' } as any,
          { type: 'message', role: 'USER', content: 'q', participantId: 'p-user' } as any,
        ],
      }))

      expect(result.preRecall?.candidates).toHaveLength(90)
      expect(mockSearchRecall).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.objectContaining({ limit: 90 }),
        expect.anything(),
        'head',
      )
    })
  })

  describe('keep-alive interval', () => {
    it('arms a keep-alive ping every 15s when compression is enabled and cache misses', async () => {
      ;(mockGetCachedCompression as jest.Mock).mockResolvedValue(undefined)
  
      const result = await runPreContextPreCompute(baseOptions({ compressionEnabled: true }))

      mockSafeEnqueue.mockClear()
      jest.advanceTimersByTime(15000)
      expect(mockSafeEnqueue).toHaveBeenCalledTimes(1)
      expect(mockEncodeKeepAlive).toHaveBeenCalled()

      result.stopKeepAlive()
      mockSafeEnqueue.mockClear()
      jest.advanceTimersByTime(30000)
      expect(mockSafeEnqueue).not.toHaveBeenCalled()
    })

    it('does NOT arm a keep-alive when compression is enabled but the cache hit', async () => {
      ;(mockGetCachedCompression as jest.Mock).mockResolvedValue({ result: {}, cachedMessageCount: 0, isFallback: false })
  
      const result = await runPreContextPreCompute(baseOptions({ compressionEnabled: true }))

      mockSafeEnqueue.mockClear()
      jest.advanceTimersByTime(60000)
      expect(mockEncodeKeepAlive).not.toHaveBeenCalled()

      result.stopKeepAlive() // idempotent no-op
    })

    it('does NOT arm a keep-alive when compression is disabled entirely', async () => {
      const result = await runPreContextPreCompute(baseOptions({ compressionEnabled: false }))

      jest.advanceTimersByTime(60000)
      expect(mockEncodeKeepAlive).not.toHaveBeenCalled()

      // stopKeepAlive must still be safe to call.
      expect(() => result.stopKeepAlive()).not.toThrow()
    })

    it('auto-stops pinging when safeEnqueue reports the stream is closed', async () => {
      ;(mockGetCachedCompression as jest.Mock).mockResolvedValue(undefined)
        mockSafeEnqueue.mockImplementation(() => false)

      const result = await runPreContextPreCompute(baseOptions({ compressionEnabled: true }))

      jest.advanceTimersByTime(15000)
      // After the first ping returned false, the interval clears itself.
      mockSafeEnqueue.mockImplementation(() => true)
      mockSafeEnqueue.mockClear()
      jest.advanceTimersByTime(30000)
      expect(mockSafeEnqueue).not.toHaveBeenCalled()

      result.stopKeepAlive()
    })
  })
})
