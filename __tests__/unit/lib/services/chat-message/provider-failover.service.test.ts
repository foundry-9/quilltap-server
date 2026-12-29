import { describe, it, expect, jest, beforeEach } from '@jest/globals'
import { formatToolsForFixture, toolsShapedFor } from '@/__tests__/helpers/failover-tools'
import { resolveConciergeSettings } from '@/lib/concierge/resolver'

/** The Concierge on duty with a Moderated chat: a refusal may fail over. */
const failoverPolicy = (uncensoredTextProfileId: string) =>
  resolveConciergeSettings({ conciergeSettings: { enabled: true, uncensoredTextProfileId } } as any)
/** The Concierge off duty: no failover at all. */
const offDutyPolicy = (uncensoredTextProfileId?: string) =>
  resolveConciergeSettings({ conciergeSettings: { enabled: false, uncensoredTextProfileId } } as any)

const mockStreamMessage = jest.fn()
const mockResolveUncensoredTextUnderstudy = jest.fn()
const mockEncodeStatusEvent = jest.fn((_encoder: TextEncoder, payload: unknown) => payload)
const mockSafeEnqueue = jest.fn((controller: { enqueue: (chunk: unknown) => void }, chunk: unknown) => {
  controller.enqueue(chunk)
})
const mockEncodeContentChunk = jest.fn((_encoder: TextEncoder, chunk: string) => chunk)
const mockProcessFileAttachmentFallback = jest.fn()
const mockGenerateImageDescription = jest.fn()

jest.mock('@/lib/logging/create-logger', () => {
  const create = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() })
  return { createServiceLogger: create, createLogger: create }
})

// The answer predicate's tool-call half: a stub raw response names its calls.
jest.mock('@/lib/services/chat-message/tool-execution.service', () => ({
  detectToolCallsInResponse: (raw: unknown) => ((raw as { toolCalls?: unknown[] } | null)?.toolCalls ?? []),
}))

jest.mock('@/lib/services/chat-message/streaming.service', () => ({
  streamMessage: (...args: any[]) => mockStreamMessage(...args),
  encodeStatusEvent: (encoder: TextEncoder, payload: unknown) => mockEncodeStatusEvent(encoder, payload),
  safeEnqueue: (controller: { enqueue: (chunk: unknown) => void }, chunk: unknown) => mockSafeEnqueue(controller, chunk),
  encodeContentChunk: (encoder: TextEncoder, chunk: string) => mockEncodeContentChunk(encoder, chunk),
  applyReasoningChunk: jest.fn(),
  flushReasoningSegment: jest.fn(),
  nextTurnSeq: (s: { nextTurnSeq?: number }) => {
    const n = s.nextTurnSeq ?? 0
    s.nextTurnSeq = n + 1
    return n
  },
}))

jest.mock('@/lib/services/dangerous-content/understudy', () => ({
  resolveUncensoredTextUnderstudy: (...args: any[]) => mockResolveUncensoredTextUnderstudy(...args),
}))

const mockPostConciergeRefusalAnnouncement = jest.fn(async (_params: unknown) => null)
const mockReadCurrentConciergeState = jest.fn(async (_chatId: unknown, snapshot?: string | null) => snapshot ?? 'moderated')
const mockReadCurrentConciergeOnDuty = jest.fn(async (_userId: unknown, snapshot: boolean) => snapshot)
jest.mock('@/lib/services/dangerous-content/current-state', () => ({
  readCurrentConciergeState: (chatId: unknown, snapshot?: string | null) => mockReadCurrentConciergeState(chatId, snapshot),
  readCurrentConciergeOnDuty: (userId: unknown, snapshot: boolean) => mockReadCurrentConciergeOnDuty(userId, snapshot),
}))

jest.mock('@/lib/services/concierge-notifications/writer', () => ({
  postConciergeRefusalAnnouncement: (params: unknown) => mockPostConciergeRefusalAnnouncement(params),
}))

const mockRecordModerationRefusal = jest.fn(async (_rec: unknown) => ({ count: 1, switched: false }))
jest.mock('@/lib/services/dangerous-content/refusal-ledger', () => ({
  recordModerationRefusal: (rec: unknown) => mockRecordModerationRefusal(rec),
}))

const mockIsModerationFinishReason = jest.fn((_r?: string | null) => false)

jest.mock('@/lib/llm/moderation-finish-reason', () => ({
  describeModerationRefusal: jest.fn(() => null),
  isModerationFinishReason: (r?: string | null) => mockIsModerationFinishReason(r),
}))

// The reroute re-runs the attachment decision against the profile it actually
// ends up calling (bug 106). Only the describer is stubbed; the predicate that
// decides *whether* to describe is the real one, since that is the half the
// bug got wrong.
jest.mock('@/lib/chat/file-attachment-fallback', () => {
  const actual = jest.requireActual('@/lib/chat/file-attachment-fallback') as Record<string, unknown>
  return {
    ...actual,
    processFileAttachmentFallback: (...args: any[]) => mockProcessFileAttachmentFallback(...args),
    generateImageDescription: (...args: any[]) => mockGenerateImageDescription(...args),
  }
})

const {
  attemptEmptyResponseRecovery,
  getEmptyResponseReason,
} = require('@/lib/services/chat-message/provider-failover.service') as typeof import('@/lib/services/chat-message/provider-failover.service')

const { buildRouteTrail } =
  require('@/lib/services/chat-message/route-trail') as typeof import('@/lib/services/chat-message/route-trail')

const makeStream = (chunks: Array<Record<string, unknown>>) => (async function* () {
  for (const chunk of chunks) {
    yield chunk
  }
})()

describe('provider-failover.service', () => {
  const encoder = new TextEncoder()
  const controller = { enqueue: jest.fn() } as any
  const baseProfile = {
    id: 'safe-1',
    name: 'Safe Profile',
    provider: 'OPENAI',
    modelName: 'gpt-4.1',
    isDangerousCompatible: false,
  } as any

  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('retries the same provider for non-dangerous empty responses and captures the streamed retry output', async () => {
    mockStreamMessage.mockReturnValueOnce(makeStream([
      { content: 'Recovered reply' },
      { done: true, usage: { totalTokens: 8 }, rawResponse: { retry: 1 } },
    ]))

    const state = {
      fullResponse: '',
      effectiveProfile: baseProfile,
      effectiveApiKey: 'sk-safe',
      usage: null,
      cacheUsage: null,
      attachmentResults: null,
      rawResponse: null,
      thoughtSignature: undefined,
      hasStartedStreaming: false,
      routeFailures: [],
      routeVia: 'primary' as const,
    }

    const result = await attemptEmptyResponseRecovery({
      state,
      toolMessagesLength: 0,
      contentWasFlaggedDangerous: false,
      conciergePolicy: offDutyPolicy('unc-1'),
      connectionProfile: baseProfile,
      formattedMessages: [{ role: 'user', content: 'Hello' }],
      modelParams: {},
      actualTools: toolsShapedFor('OPENAI'),
      resolvedToolMode: 'native' as const,
      formatToolsFor: formatToolsForFixture,
      useNativeWebSearch: false,
      userId: 'user-1',
      chatId: 'chat-1',
      character: { id: 'char-1', name: 'Alice' } as any,
      controller,
      encoder,
      preGeneratedAssistantMessageId: 'msg-1',
    })

    expect(result.sameProviderRetryAttempted).toBe(true)
    expect(result.uncensoredRetryAttempted).toBe(false)
    expect(state.fullResponse).toBe('Recovered reply')
    expect(controller.enqueue).toHaveBeenCalledWith('Recovered reply')
  })

  it('keeps a re-stream\'s own thinking blocks beside its raw response, never the failed response\'s (#548)', async () => {
    const stale = [{ type: 'redacted_thinking', data: 'opaque-from-the-empty-answer' }]
    const fresh = [{ type: 'thinking', thinking: 'Answer this time.', signature: 'sig-retry' }]
    const recover = (state: Record<string, unknown>) => attemptEmptyResponseRecovery({
      state: state as never,
      toolMessagesLength: 0,
      contentWasFlaggedDangerous: false,
      conciergePolicy: offDutyPolicy('unc-1'),
      connectionProfile: baseProfile,
      formattedMessages: [{ role: 'user', content: 'Hello' }],
      modelParams: {},
      actualTools: toolsShapedFor('OPENAI'),
      resolvedToolMode: 'native' as const,
      formatToolsFor: formatToolsForFixture,
      useNativeWebSearch: false,
      userId: 'user-1',
      chatId: 'chat-1',
      character: { id: 'char-1', name: 'Alice' } as any,
      controller,
      encoder,
      preGeneratedAssistantMessageId: 'msg-1',
    })
    const freshStateWith = (thinkingBlocks: unknown[]) => ({
      fullResponse: '',
      effectiveProfile: baseProfile,
      effectiveApiKey: 'sk-safe',
      usage: null,
      cacheUsage: null,
      attachmentResults: null,
      rawResponse: null,
      thoughtSignature: undefined,
      thinkingBlocks,
      hasStartedStreaming: false,
      routeFailures: [],
      routeVia: 'primary' as const,
    })

    mockStreamMessage.mockReturnValueOnce(makeStream([
      { content: 'Recovered reply' },
      { done: true, rawResponse: { retry: 1 }, thinkingBlocks: fresh },
    ]))
    const withBlocks = freshStateWith(stale)
    await recover(withBlocks)
    expect(withBlocks.rawResponse).toEqual({ retry: 1 })
    expect(withBlocks.thinkingBlocks).toBe(fresh)

    mockStreamMessage.mockReturnValueOnce(makeStream([
      { content: 'Recovered reply' },
      { done: true, rawResponse: { retry: 2 } },
    ]))
    const withoutBlocks = freshStateWith(stale)
    await recover(withoutBlocks)
    expect(withoutBlocks.rawResponse).toEqual({ retry: 2 })
    expect(withoutBlocks.thinkingBlocks).toBeUndefined()
  })

  it('falls back to the uncensored provider when the safe provider stays empty', async () => {
    const uncensoredProfile = {
      id: 'unc-1',
      name: 'Uncensored Profile',
      provider: 'LOCAL',
      modelName: 'llama-uncensored',
      isDangerousCompatible: true,
    }

    mockStreamMessage
      .mockReturnValueOnce(makeStream([
        { done: true, usage: { totalTokens: 5 }, rawResponse: { retry: 'same' } },
      ]))
      .mockReturnValueOnce(makeStream([
        { content: 'Uncensored reply' },
        { done: true, usage: { totalTokens: 9 }, rawResponse: { retry: 'uncensored' } },
      ]))

    ;(mockResolveUncensoredTextUnderstudy as jest.Mock).mockResolvedValue({
        profile: uncensoredProfile,
        apiKey: 'sk-uncensored',
      })

    const state = {
      fullResponse: '',
      effectiveProfile: baseProfile,
      effectiveApiKey: 'sk-safe',
      usage: null,
      cacheUsage: null,
      attachmentResults: null,
      rawResponse: null,
      thoughtSignature: undefined,
      hasStartedStreaming: false,
      routeFailures: [],
      routeVia: 'primary' as const,
    }

    const result = await attemptEmptyResponseRecovery({
      state,
      toolMessagesLength: 0,
      contentWasFlaggedDangerous: false,
      conciergePolicy: failoverPolicy('unc-1'),
      connectionProfile: baseProfile,
      formattedMessages: [{ role: 'user', content: 'Hello' }],
      modelParams: {},
      actualTools: toolsShapedFor('OPENAI'),
      resolvedToolMode: 'native' as const,
      formatToolsFor: formatToolsForFixture,
      useNativeWebSearch: false,
      userId: 'user-1',
      chatId: 'chat-1',
      character: { id: 'char-1', name: 'Alice' } as any,
      controller,
      encoder,
      preGeneratedAssistantMessageId: 'msg-1',
    })

    expect(result.sameProviderRetryAttempted).toBe(true)
    expect(result.uncensoredRetryAttempted).toBe(true)
    expect(state.fullResponse).toBe('Uncensored reply')
    expect(state.effectiveProfile).toEqual(uncensoredProfile)
    expect(state.effectiveApiKey).toBe('sk-uncensored')
  })

  it('skips the same-provider retry for content already flagged as dangerous', async () => {
    const state = {
      fullResponse: '',
      effectiveProfile: baseProfile,
      effectiveApiKey: 'sk-safe',
      usage: null,
      cacheUsage: null,
      attachmentResults: null,
      rawResponse: null,
      thoughtSignature: undefined,
      hasStartedStreaming: false,
      routeFailures: [],
      routeVia: 'primary' as const,
    }

    const result = await attemptEmptyResponseRecovery({
      state,
      toolMessagesLength: 0,
      contentWasFlaggedDangerous: true,
      conciergePolicy: offDutyPolicy('unc-1'),
      connectionProfile: baseProfile,
      formattedMessages: [{ role: 'user', content: 'Hello' }],
      modelParams: {},
      actualTools: toolsShapedFor('OPENAI'),
      resolvedToolMode: 'native' as const,
      formatToolsFor: formatToolsForFixture,
      useNativeWebSearch: false,
      userId: 'user-1',
      chatId: 'chat-1',
      character: { id: 'char-1', name: 'Alice' } as any,
      controller,
      encoder,
      preGeneratedAssistantMessageId: 'msg-1',
    })

    expect(result.sameProviderRetryAttempted).toBe(false)
    expect(mockStreamMessage).not.toHaveBeenCalled()
  })

  describe('the reroute re-decides this turn\'s attachments (bug 106)', () => {
    const imageAttachment = {
      id: 'file-1',
      filename: 'i-made-you-something.png',
      mimeType: 'image/png',
      size: 12345,
      data: 'BASE64BYTES',
    }

    const visionPrimary = {
      ...baseProfile,
      id: 'vision-1',
      name: 'Z.AI GLM',
      provider: 'Z_AI',
      modelName: 'glm-5.3-flash',
      supportsImageUpload: true,
    } as any

    const textOnlyUncensored = {
      id: 'unc-text',
      name: 'DeepSeek V4 Flash',
      provider: 'DEEPSEEK',
      modelName: 'deepseek-v4-flash-latest',
      supportsImageUpload: false,
      isDangerousCompatible: true,
    } as any

    const messagesWithImage = () => [
      { role: 'user', content: 'I made you something' as string, attachments: [imageAttachment] },
    ]

    const freshState = () => ({
      fullResponse: '',
      effectiveProfile: visionPrimary,
      effectiveApiKey: 'sk-vision',
      usage: null,
      cacheUsage: null,
      attachmentResults: null,
      rawResponse: null,
      thoughtSignature: undefined,
      hasStartedStreaming: false,
      routeFailures: [],
      routeVia: 'primary' as const,
    })

    const repos = {
      connections: {
        findById: jest.fn(),
        findByUserId: jest.fn(async () => []),
        findApiKeyById: jest.fn(async () => null),
      },
      chatSettings: { findByUserId: jest.fn(async () => null) },
    } as any

    it('replaces bytes the substitute cannot read with their description', async () => {
      mockProcessFileAttachmentFallback.mockResolvedValue({
        type: 'image_description',
        imageDescription: 'A hand-lettered card reading "for you".',
        processingMetadata: { originalFilename: imageAttachment.filename },
      })

      mockStreamMessage
        .mockReturnValueOnce(makeStream([{ done: true }]))
        .mockReturnValueOnce(makeStream([
          { content: 'Thank you.' },
          { done: true },
        ]))

      ;(mockResolveUncensoredTextUnderstudy as jest.Mock).mockResolvedValue({
        profile: textOnlyUncensored,
        apiKey: 'sk-unc',
      })

      const state = freshState()

      await attemptEmptyResponseRecovery({
        state,
        toolMessagesLength: 0,
        contentWasFlaggedDangerous: false,
        conciergePolicy: failoverPolicy('unc-text'),
        connectionProfile: visionPrimary,
        formattedMessages: messagesWithImage(),
        modelParams: {},
        actualTools: toolsShapedFor('OPENAI'),
        resolvedToolMode: 'native' as const,
        formatToolsFor: formatToolsForFixture,
        useNativeWebSearch: false,
        userId: 'user-1',
        chatId: 'chat-1',
        character: { id: 'char-1', name: 'Abigail' } as any,
        controller,
        encoder,
        preGeneratedAssistantMessageId: 'msg-1',
        repos,
      })

      // The same-provider retry keeps the array it was built with; only the
      // reroute re-decides.
      const [firstCall] = (mockStreamMessage as jest.Mock).mock.calls[0] as any[]
      expect(firstCall.messages[0].attachments).toEqual([imageAttachment])

      const [rerouteCall] = (mockStreamMessage as jest.Mock).mock.calls[1] as any[]
      expect(rerouteCall.connectionProfile).toBe(textOnlyUncensored)
      expect(rerouteCall.messages[0].attachments).toBeUndefined()
      expect(rerouteCall.messages[0].content).toContain('A hand-lettered card')
      expect(rerouteCall.messages[0].content).toContain('I made you something')

      expect(state.fullResponse).toBe('Thank you.')
    })

    it('tells the router what the turn is carrying', async () => {
      mockStreamMessage.mockReturnValue(makeStream([{ done: true }]))
      ;(mockResolveUncensoredTextUnderstudy as jest.Mock).mockResolvedValue(null)

      await attemptEmptyResponseRecovery({
        state: freshState(),
        toolMessagesLength: 0,
        contentWasFlaggedDangerous: false,
        conciergePolicy: failoverPolicy('unc-text'),
        connectionProfile: visionPrimary,
        formattedMessages: messagesWithImage(),
        modelParams: {},
        actualTools: toolsShapedFor('OPENAI'),
        resolvedToolMode: 'native' as const,
        formatToolsFor: formatToolsForFixture,
        useNativeWebSearch: false,
        userId: 'user-1',
        chatId: 'chat-1',
        character: { id: 'char-1', name: 'Abigail' } as any,
        controller,
        encoder,
        repos,
      })

      expect(mockResolveUncensoredTextUnderstudy).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'user-1', turnAttachmentMimeTypes: ['image/png'] }),
      )
    })

    it('leaves the array alone when the substitute can read the images too', async () => {
      // A vision model on a plugin that can actually put bytes on the wire —
      // both halves of bug 91's predicate, not just the operator's tick.
      const visionUncensored = {
        ...textOnlyUncensored,
        id: 'unc-vision',
        provider: 'ANTHROPIC',
        modelName: 'claude-opus-5',
        supportsImageUpload: true,
      }

      mockStreamMessage
        .mockReturnValueOnce(makeStream([{ done: true }]))
        .mockReturnValueOnce(makeStream([{ content: 'Lovely.' }, { done: true }]))

      ;(mockResolveUncensoredTextUnderstudy as jest.Mock).mockResolvedValue({
        profile: visionUncensored,
        apiKey: 'sk-unc',
      })

      await attemptEmptyResponseRecovery({
        state: freshState(),
        toolMessagesLength: 0,
        contentWasFlaggedDangerous: false,
        conciergePolicy: failoverPolicy('unc-vision'),
        connectionProfile: visionPrimary,
        formattedMessages: messagesWithImage(),
        modelParams: {},
        actualTools: toolsShapedFor('OPENAI'),
        resolvedToolMode: 'native' as const,
        formatToolsFor: formatToolsForFixture,
        useNativeWebSearch: false,
        userId: 'user-1',
        chatId: 'chat-1',
        character: { id: 'char-1', name: 'Abigail' } as any,
        controller,
        encoder,
        repos,
      })

      const [rerouteCall] = (mockStreamMessage as jest.Mock).mock.calls[1] as any[]
      expect(rerouteCall.messages[0].attachments).toEqual([imageAttachment])
      expect(mockProcessFileAttachmentFallback).not.toHaveBeenCalled()
    })

    it('re-applies the whole transport budget: a substitute with a lower image cap gets fewer images', async () => {
      const tightUncensored = {
        ...textOnlyUncensored,
        id: 'unc-tight',
        provider: 'ANTHROPIC',
        modelName: 'claude-opus-5',
        supportsImageUpload: true,
        maxImagesPerRequest: 1,
      }
      const older = { ...imageAttachment, id: 'file-old', filename: 'older.png', transport: { origin: 'lantern', createdAt: 1, describable: true } }
      const newer = { ...imageAttachment, id: 'file-new', filename: 'newer.png', transport: { origin: 'lantern', createdAt: 2, describable: true } }
      mockGenerateImageDescription.mockResolvedValue({
        type: 'image_description',
        imageDescription: 'An older portrait.',
        processingMetadata: { originalFilename: 'older.png' },
      })

      mockStreamMessage
        .mockReturnValueOnce(makeStream([{ done: true }]))
        .mockReturnValueOnce(makeStream([{ content: 'Lovely.' }, { done: true }]))
      ;(mockResolveUncensoredTextUnderstudy as jest.Mock).mockResolvedValue({
        profile: tightUncensored,
        apiKey: 'sk-unc',
      })

      await attemptEmptyResponseRecovery({
        state: freshState(),
        toolMessagesLength: 0,
        contentWasFlaggedDangerous: false,
        conciergePolicy: failoverPolicy('unc-tight'),
        connectionProfile: visionPrimary,
        formattedMessages: [{ role: 'user', content: 'Two pictures', attachments: [older, newer] }],
        modelParams: {},
        actualTools: toolsShapedFor('OPENAI'),
        resolvedToolMode: 'native' as const,
        formatToolsFor: formatToolsForFixture,
        useNativeWebSearch: false,
        userId: 'user-1',
        chatId: 'chat-1',
        character: { id: 'char-1', name: 'Abigail' } as any,
        controller,
        encoder,
        repos,
      })

      const [rerouteCall] = (mockStreamMessage as jest.Mock).mock.calls[1] as any[]
      expect(rerouteCall.messages[0].attachments.map((a: { id: string }) => a.id)).toEqual(['file-new'])
      expect(rerouteCall.messages[0].content).toContain('An older portrait.')
      expect(mockProcessFileAttachmentFallback).not.toHaveBeenCalled()
    })
  })

  it('builds the expected empty-response reason for failover outcomes', () => {
    expect(getEmptyResponseReason({
      uncensoredRetryAttempted: true,
      sameProviderRetryAttempted: true,
      contentWasFlaggedDangerous: false,
    })).toContain('uncensored provider also returned empty')

    expect(getEmptyResponseReason({
      uncensoredRetryAttempted: false,
      sameProviderRetryAttempted: false,
      contentWasFlaggedDangerous: true,
    })).toContain('Concierge flagged this content as dangerous')
  })
})

/**
 * The route trail left on the message by the empty-response recovery: who was
 * asked, in what order, and on what evidence a refusal was called.
 */
describe('provider-failover.service — the route trail', () => {
  const encoder = new TextEncoder()
  const controller = { enqueue: jest.fn() } as any
  const baseProfile = {
    id: 'safe-1',
    name: 'Safe Profile',
    provider: 'OPENAI',
    modelName: 'gpt-4.1',
    isDangerousCompatible: false,
  } as any
  const uncensoredProfile = {
    id: 'unc-1',
    name: 'Uncensored Profile',
    provider: 'LOCAL',
    modelName: 'llama-uncensored',
    isDangerousCompatible: true,
  } as any

  const freshState = (overrides: Record<string, unknown> = {}) => ({
    fullResponse: '',
    effectiveProfile: baseProfile,
    effectiveApiKey: 'sk-safe',
    usage: null,
    cacheUsage: null,
    attachmentResults: null,
    rawResponse: null,
    thoughtSignature: undefined,
    hasStartedStreaming: false,
    routeFailures: [],
    routeVia: 'primary' as const,
    ...overrides,
  })

  const recover = (state: any, over: Record<string, unknown> = {}) => attemptEmptyResponseRecovery({
    state,
    toolMessagesLength: 0,
    contentWasFlaggedDangerous: false,
    conciergePolicy: offDutyPolicy('unc-1'),
    connectionProfile: baseProfile,
    formattedMessages: [{ role: 'user', content: 'Hello' }],
    modelParams: {},
    actualTools: toolsShapedFor('OPENAI'),
    resolvedToolMode: 'native' as const,
    formatToolsFor: formatToolsForFixture,
    useNativeWebSearch: false,
    userId: 'user-1',
    chatId: 'chat-1',
    character: { id: 'char-1', name: 'Alice' } as any,
    controller,
    encoder,
    preGeneratedAssistantMessageId: 'msg-1',
    ...over,
  } as any)

  beforeEach(() => {
    jest.clearAllMocks()
    mockIsModerationFinishReason.mockReturnValue(false)
  })

  it('writes nothing when the turn produced an answer of its own', async () => {
    const state = freshState({ fullResponse: 'All is well.' })

    await recover(state)

    expect(buildRouteTrail(state)).toBeNull()
  })

  it('records the empty primary, then the same-profile retry that answered', async () => {
    mockStreamMessage.mockReturnValueOnce(makeStream([
      { content: 'Recovered reply' },
      { done: true, rawResponse: { retry: 1 } },
    ]))
    const state = freshState()

    await recover(state)

    expect(state.routeVia).toBe('retry')
    expect(buildRouteTrail(state)).toEqual([
      expect.objectContaining({
        profileId: 'safe-1', via: 'primary', outcome: 'failed', trigger: 'empty-response',
      }),
      expect.objectContaining({
        profileId: 'safe-1', via: 'retry', outcome: 'answered',
      }),
    ])
  })

  it('calls an empty body on a flagged turn a refusal, inferred, and credits the Concierge\'s stand-in', async () => {
    mockStreamMessage.mockReturnValueOnce(makeStream([
      { content: 'Uncensored reply' },
      { done: true, rawResponse: { retry: 'uncensored' } },
    ]))
    ;(mockResolveUncensoredTextUnderstudy as jest.Mock).mockResolvedValue({
        profile: uncensoredProfile,
        apiKey: 'sk-uncensored',
      })
    const state = freshState()

    await recover(state, {
      contentWasFlaggedDangerous: true,
      conciergePolicy: failoverPolicy('unc-1'),
    })

    expect(state.routeVia).toBe('concierge')
    expect(buildRouteTrail(state)).toEqual([
      expect.objectContaining({
        profileId: 'safe-1', via: 'primary', outcome: 'refused',
        trigger: 'moderation-refusal', evidence: 'inferred',
      }),
      expect.objectContaining({
        profileId: 'unc-1', profileName: 'Uncensored Profile', via: 'concierge', outcome: 'answered',
      }),
    ])
  })

  it('names the uncensored profile even when it too comes back empty', async () => {
    // Same-profile retry, then the uncensored reroute — both silent.
    mockStreamMessage
      .mockReturnValueOnce(makeStream([{ done: true, rawResponse: { retry: 'same' } }]))
      .mockReturnValueOnce(makeStream([{ done: true, rawResponse: { retry: 'uncensored' } }]))
    ;(mockResolveUncensoredTextUnderstudy as jest.Mock).mockResolvedValue({
        profile: uncensoredProfile,
        apiKey: 'sk-uncensored',
      })
    const state = freshState()

    await recover(state, {
      conciergePolicy: failoverPolicy('unc-1'),
    })

    // The existing code never swaps `effectiveProfile` for an uncensored
    // profile that answers nothing, so this row is the ONLY record of it.
    expect(state.effectiveProfile.id).toBe('safe-1')
    expect(state.routeFailures.map((a: any) => [a.profileName, a.via, a.outcome])).toEqual([
      ['Safe Profile', 'primary', 'failed'],
      ['Safe Profile', 'retry', 'failed'],
      ['Uncensored Profile', 'concierge', 'failed'],
    ])
  })

  it('takes a provider\'s stated moderation stop as a refusal on the evidence of the finish reason', async () => {
    mockIsModerationFinishReason.mockReturnValue(true)
    const state = freshState({ rawResponse: { choices: [{ finish_reason: 'content_filter' }] } })

    await recover(state, { conciergePolicy: offDutyPolicy() })

    expect(state.routeFailures[0]).toMatchObject({
      outcome: 'refused',
      trigger: 'moderation-refusal',
      evidence: 'finish-reason',
      detail: 'finish_reason: content_filter',
    })
  })

  it('carries `via: concierge` on the opening row when the pre-call reroute had already swapped the profile', async () => {
    mockStreamMessage.mockReturnValueOnce(makeStream([
      { content: 'Recovered reply' },
      { done: true },
    ]))
    const state = freshState({ effectiveProfile: uncensoredProfile, routeVia: 'concierge' as const })

    await recover(state)

    expect(state.routeFailures[0]).toMatchObject({ profileId: 'unc-1', via: 'concierge' })
  })

  describe('a Locked chat', () => {
    it('never asks the uncensored understudy, and says the refusal stands', async () => {
      mockIsModerationFinishReason.mockReturnValue(true)
      const state = freshState({ rawResponse: { choices: [{ finish_reason: 'content_filter' }] } })

      await recover(state, {
        conciergePolicy: failoverPolicy('unc-1'),
        conciergeState: 'locked',
      })

      expect(mockResolveUncensoredTextUnderstudy).not.toHaveBeenCalled()
      expect(mockPostConciergeRefusalAnnouncement).toHaveBeenCalledWith(expect.objectContaining({
        chatId: 'chat-1',
        kind: 'refusal-not-permitted',
        details: expect.objectContaining({ purpose: 'text', reason: 'locked' }),
      }))
      expect(mockRecordModerationRefusal).toHaveBeenCalledTimes(1)
    })

    it('reads the state at refusal time: a chat locked mid-turn is not rerouted', async () => {
      mockIsModerationFinishReason.mockReturnValue(true)
      mockReadCurrentConciergeState.mockResolvedValueOnce('locked')
      const state = freshState({ rawResponse: { choices: [{ finish_reason: 'content_filter' }] } })

      await recover(state, {
        conciergePolicy: failoverPolicy('unc-1'),
        conciergeState: 'moderated',
      })

      expect(mockReadCurrentConciergeState).toHaveBeenCalledWith('chat-1', 'moderated')
      expect(mockResolveUncensoredTextUnderstudy).not.toHaveBeenCalled()
      expect(mockPostConciergeRefusalAnnouncement).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'refusal-not-permitted',
        details: expect.objectContaining({ reason: 'locked' }),
      }))
    })

    it('posts nothing for a plain empty body on a Locked chat', async () => {
      mockStreamMessage.mockReturnValueOnce(makeStream([{ done: true, rawResponse: null }]))
      const state = freshState()

      await recover(state, {
        conciergePolicy: failoverPolicy('unc-1'),
        conciergeState: 'locked',
      })

      expect(mockResolveUncensoredTextUnderstudy).not.toHaveBeenCalled()
      expect(mockPostConciergeRefusalAnnouncement).not.toHaveBeenCalled()
    })
  })

  describe('the refusal ledger', () => {
    it('records a stated opening refusal once', async () => {
      mockIsModerationFinishReason.mockReturnValue(true)
      const state = freshState({ rawResponse: { choices: [{ finish_reason: 'content_filter' }] } })

      await recover(state, { conciergePolicy: offDutyPolicy() })

      expect(mockRecordModerationRefusal).toHaveBeenCalledTimes(1)
      expect(mockRecordModerationRefusal).toHaveBeenCalledWith(expect.objectContaining({
        chatId: 'chat-1', kind: 'text', purpose: 'chat',
        refusedProfileId: 'safe-1', provider: 'OPENAI', evidence: 'finish-reason', rerouted: false,
      }))
    })

    it('records a refusal the same-provider retry states after a plain empty opening', async () => {
      mockIsModerationFinishReason.mockImplementation((r) => r === 'content_filter')
      mockStreamMessage.mockReturnValueOnce(makeStream([
        { done: true, rawResponse: { choices: [{ finish_reason: 'content_filter' }] } },
      ]))
      const state = freshState()

      await recover(state, { conciergePolicy: offDutyPolicy() })

      expect(state.routeFailures.map((a: any) => [a.via, a.outcome])).toEqual([
        ['primary', 'failed'],
        ['retry', 'refused'],
      ])
      expect(mockRecordModerationRefusal).toHaveBeenCalledTimes(1)
      expect(mockRecordModerationRefusal).toHaveBeenCalledWith(expect.objectContaining({
        refusedProfileId: 'safe-1', evidence: 'finish-reason',
      }))
    })

    it('records nothing for a plain empty body that no one called a refusal', async () => {
      mockStreamMessage.mockReturnValueOnce(makeStream([{ done: true, rawResponse: null }]))
      const state = freshState()

      await recover(state, { conciergePolicy: offDutyPolicy() })

      expect(mockRecordModerationRefusal).not.toHaveBeenCalled()
    })
  })
})
