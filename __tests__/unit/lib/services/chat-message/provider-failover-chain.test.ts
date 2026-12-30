/**
 * Hard-error failover: the chain walk inside provider-failover.service.
 *
 * Covers the swap semantics the rest of the turn depends on — who ends up in
 * `state.effectiveProfile`, what the buffers hold, and which failures the
 * chain declines to touch at all.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals'
import { formatToolsForFixture, toolsShapedFor } from '@/__tests__/helpers/failover-tools'

const mockStreamMessageImpl = jest.fn<(opts: Record<string, unknown>) => AsyncGenerator<any>>()
const mockSafeEnqueue = jest.fn()
const mockEncodeStatusEvent = jest.fn((_e: unknown, payload: unknown) => payload)

jest.mock('@/lib/logging/create-logger', () => {
  const create = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() })
  return { createServiceLogger: create, createLogger: create }
})

// The answer predicate's tool-call half: a stub raw response names its calls.
jest.mock('@/lib/services/chat-message/tool-execution.service', () => ({
  detectToolCallsInResponse: (raw: unknown) => ((raw as { toolCalls?: unknown[] } | null)?.toolCalls ?? []),
}))

jest.mock('@/lib/services/chat-message/streaming.service', () => ({
  streamMessage: (opts: Record<string, unknown>) => mockStreamMessageImpl(opts),
  encodeContentChunk: (_e: unknown, text: string) => text,
  encodeStatusEvent: (e: unknown, payload: unknown) => mockEncodeStatusEvent(e, payload),
  safeEnqueue: (...args: any[]) => mockSafeEnqueue(...(args as [])),
  applyReasoningChunk: jest.fn(),
  flushReasoningSegment: jest.fn(),
}))

jest.mock('@/lib/services/dangerous-content/provider-routing.service', () => ({
  resolveProviderForDangerousContent: jest.fn(),
}))

const mockIsModerationFinishReason = jest.fn<(r: string | null | undefined) => boolean>(() => false)

jest.mock('@/lib/llm/moderation-finish-reason', () => ({
  describeModerationRefusal: jest.fn(() => null),
  isModerationFinishReason: (r: string | null | undefined) => mockIsModerationFinishReason(r),
}))

const { attemptHardErrorFailover } =
  require('@/lib/services/chat-message/provider-failover.service') as typeof import('@/lib/services/chat-message/provider-failover.service')
const { buildRouteTrail } =
  require('@/lib/services/chat-message/route-trail') as typeof import('@/lib/services/chat-message/route-trail')

import { PLUGIN_ERROR_CODES } from '@quilltap/plugin-sdk'
import { pluginError } from '@quilltap/plugin-sdk/runtime'
import { TokenLimitError } from '@/lib/llm/errors'
import type { ConnectionProfile } from '@/lib/schemas/types'
import type { StreamingState } from '@/lib/services/chat-message/types'

function makeProfile(overrides: Partial<ConnectionProfile> = {}): ConnectionProfile {
  return {
    id: 'p-primary', name: 'Primary', provider: 'ANTHROPIC',
    transport: 'api', courierDeltaMode: true, apiKeyId: 'k1', baseUrl: null,
    modelName: 'claude-sonnet', parameters: {}, isDefault: false, isCheap: false,
    allowWebSearch: false, useNativeWebSearch: false, allowToolUse: true,
    pseudoToolMode: 'auto', multiCharacterPrefill: null,
    fallbackProfileId: null, allowTierFallback: false,
    modelClass: 'Standard', maxContext: null, maxTokens: null,
    isDangerousCompatible: false, supportsImageUpload: false, tags: [], sortIndex: 0,
    totalTokens: 0, totalPromptTokens: 0, totalCompletionTokens: 0, messageCount: 0,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  } as ConnectionProfile
}

function makeState(profile: ConnectionProfile, overrides: Partial<StreamingState> = {}): StreamingState {
  return {
    fullResponse: '', effectiveProfile: profile, effectiveApiKey: 'primary-key',
    usage: null, cacheUsage: null, attachmentResults: null, rawResponse: null,
    hasStartedStreaming: false,
    routeFailures: [], routeVia: 'primary',
    ...overrides,
  } as StreamingState
}

function makeRepos(profiles: ConnectionProfile[]) {
  return {
    connections: {
      findById: async (id: string) => profiles.find((p) => p.id === id) ?? null,
      findAll: async () => profiles,
      findApiKeyById: async (id: string) => ({ key_value: `key-for-${id}` }),
    },
  }
}

function streamYielding(chunks: Array<{ content?: string; done?: boolean; rawResponse?: unknown; usage?: StreamingState['usage'] }>) {
  return async function* () {
    for (const c of chunks) yield c
  }
}

function baseOpts(state: StreamingState, repos: ReturnType<typeof makeRepos>) {
  return {
    state,
    repos,
    context: {
      userId: 'u1', purpose: 'chat' as const, dangerous: false,
      needsVision: false, needsTools: false, alreadyTried: [],
    },
    formattedMessages: [{ role: 'user', content: 'hello' }],
    modelParams: {},
    actualTools: toolsShapedFor('ANTHROPIC'),
    resolvedToolMode: 'native' as const,
    formatToolsFor: formatToolsForFixture,
    useNativeWebSearch: false,
    chatId: 'chat-1',
    character: { id: 'ch-1', name: 'Alice' },
    controller: { enqueue: jest.fn() } as any,
    encoder: new TextEncoder(),
  }
}

describe('attemptHardErrorFailover', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('does nothing at all for a failure the chain refuses to act on', async () => {
    const primary = makeProfile({ fallbackProfileId: 'p-understudy' })
    const understudy = makeProfile({ id: 'p-understudy', name: 'Understudy' })
    const state = makeState(primary)

    const result = await attemptHardErrorFailover({
      ...baseOpts(state, makeRepos([primary, understudy])),
      error: new TokenLimitError('ANTHROPIC', 210311, 200000),
    })

    expect(result).toEqual({ recovered: false, attempts: [], tierPickWasOffered: false })
    expect(mockStreamMessageImpl).not.toHaveBeenCalled()
  })

  it('does nothing once content has already reached the user', async () => {
    const primary = makeProfile({ fallbackProfileId: 'p-understudy' })
    const understudy = makeProfile({ id: 'p-understudy', name: 'Understudy' })
    const state = makeState(primary, { hasStartedStreaming: true, fullResponse: 'Half a sen' })

    const result = await attemptHardErrorFailover({
      ...baseOpts(state, makeRepos([primary, understudy])),
      error: pluginError(PLUGIN_ERROR_CODES.AUTH, 'Invalid or missing API key'),
    })

    expect(result.recovered).toBe(false)
    expect(mockStreamMessageImpl).not.toHaveBeenCalled()
    // The partial is left intact for preservePartialOnError.
    expect(state.fullResponse).toBe('Half a sen')
  })

  it('hands the turn to the understudy and swaps the effective profile', async () => {
    const primary = makeProfile({ fallbackProfileId: 'p-understudy' })
    const understudy = makeProfile({ id: 'p-understudy', name: 'Understudy', provider: 'OPENAI' })
    const state = makeState(primary)

    mockStreamMessageImpl.mockImplementation(
      streamYielding([{ content: 'The understudy speaks.' }, { done: true }]) as never
    )

    const result = await attemptHardErrorFailover({
      ...baseOpts(state, makeRepos([primary, understudy])),
      error: pluginError(PLUGIN_ERROR_CODES.AUTH, 'Invalid or missing API key'),
    })

    expect(result.recovered).toBe(true)
    expect(state.fullResponse).toBe('The understudy speaks.')
    expect(state.effectiveProfile.id).toBe('p-understudy')
    expect(state.effectiveApiKey).toBe('key-for-k1')
    // The primary's failure still leads the trail.
    expect(result.attempts.map((a) => a.profileName)).toEqual(['Primary'])
  })

  it('keeps what the replaced call used in the turn\'s counts', async () => {
    const primary = makeProfile({ fallbackProfileId: 'p-understudy' })
    const understudy = makeProfile({ id: 'p-understudy', name: 'Understudy', provider: 'OPENAI' })
    const state = makeState(primary, { usage: { promptTokens: 100, completionTokens: 5, totalTokens: 105 } })

    mockStreamMessageImpl.mockImplementation(
      streamYielding([
        { content: 'The understudy speaks.' },
        { done: true, usage: { promptTokens: 90, completionTokens: 20, totalTokens: 110 } },
      ]) as never
    )

    await attemptHardErrorFailover({
      ...baseOpts(state, makeRepos([primary, understudy])),
      error: pluginError(PLUGIN_ERROR_CODES.AUTH, 'Invalid or missing API key'),
    })

    expect(state.usage).toEqual({ promptTokens: 190, completionTokens: 25, totalTokens: 215 })
  })

  it('emits a failing-over status naming the understudy', async () => {
    const primary = makeProfile({ fallbackProfileId: 'p-understudy' })
    const understudy = makeProfile({ id: 'p-understudy', name: 'Understudy' })
    const state = makeState(primary)

    mockStreamMessageImpl.mockImplementation(
      streamYielding([{ content: 'ok' }, { done: true }]) as never
    )

    await attemptHardErrorFailover({
      ...baseOpts(state, makeRepos([primary, understudy])),
      error: pluginError(PLUGIN_ERROR_CODES.AUTH, 'Invalid or missing API key'),
    })

    const statuses = mockEncodeStatusEvent.mock.calls.map((c) => c[1] as { stage: string; message: string })
    expect(statuses.some((s) => s.stage === 'failing-over' && s.message.includes('Understudy')))
      .toBe(true)
  })

  it('does not glue the understudy\'s answer onto the failed attempt\'s buffers', async () => {
    const primary = makeProfile({ fallbackProfileId: 'p-understudy' })
    const understudy = makeProfile({ id: 'p-understudy', name: 'Understudy' })
    // Reasoning arrived before the primary died, but no prose did.
    const state = makeState(primary, { reasoningContent: 'the primary was mulling' })

    mockStreamMessageImpl.mockImplementation(
      streamYielding([{ content: 'Fresh.' }, { done: true }]) as never
    )

    await attemptHardErrorFailover({
      ...baseOpts(state, makeRepos([primary, understudy])),
      error: pluginError(PLUGIN_ERROR_CODES.AUTH, 'Invalid or missing API key'),
    })

    expect(state.fullResponse).toBe('Fresh.')
    expect(state.reasoningContent).toBe('')
  })

  it('moves on when an understudy fails too, and records both', async () => {
    const primary = makeProfile({ fallbackProfileId: 'p-understudy', allowTierFallback: true })
    const understudy = makeProfile({ id: 'p-understudy', name: 'Understudy', provider: 'OPENAI' })
    const spare = makeProfile({ id: 'p-spare', name: 'Spare', provider: 'GOOGLE' })
    const state = makeState(primary)

    mockStreamMessageImpl
      .mockImplementationOnce((() => { throw new Error('503 Service Unavailable') }) as never)
      .mockImplementationOnce(streamYielding([{ content: 'Third time lucky.' }, { done: true }]) as never)

    const result = await attemptHardErrorFailover({
      ...baseOpts(state, makeRepos([primary, understudy, spare])),
      error: pluginError(PLUGIN_ERROR_CODES.AUTH, 'Invalid or missing API key'),
    })

    expect(result.recovered).toBe(true)
    expect(state.effectiveProfile.id).toBe('p-spare')
    expect(result.attempts.map((a) => [a.profileName, a.trigger])).toEqual([
      ['Primary', 'auth'],
      ['Understudy', 'provider-error'],
    ])
  })

  it('treats an understudy\'s empty response as a failure and keeps walking', async () => {
    const primary = makeProfile({ fallbackProfileId: 'p-understudy' })
    const understudy = makeProfile({ id: 'p-understudy', name: 'Understudy' })
    const state = makeState(primary)

    mockStreamMessageImpl.mockImplementation(streamYielding([{ done: true }]) as never)

    const result = await attemptHardErrorFailover({
      ...baseOpts(state, makeRepos([primary, understudy])),
      error: pluginError(PLUGIN_ERROR_CODES.AUTH, 'Invalid or missing API key'),
    })

    expect(result.recovered).toBe(false)
    expect(result.attempts.map((a) => a.trigger)).toEqual(['auth', 'empty-response'])
  })

  it('leaves the buffers empty when the chain is exhausted', async () => {
    const primary = makeProfile({ fallbackProfileId: 'p-understudy' })
    const understudy = makeProfile({ id: 'p-understudy', name: 'Understudy' })
    const state = makeState(primary)

    mockStreamMessageImpl.mockImplementation(
      (() => { throw new Error('503 Service Unavailable') }) as never
    )

    const result = await attemptHardErrorFailover({
      ...baseOpts(state, makeRepos([primary, understudy])),
      error: pluginError(PLUGIN_ERROR_CODES.AUTH, 'Invalid or missing API key'),
    })

    expect(result.recovered).toBe(false)
    expect(state.fullResponse).toBe('')
    // Not swapped: nobody answered, so the message stays attributed to the
    // profile the user actually chose.
    expect(state.effectiveProfile.id).toBe('p-primary')
  })

  it('retries the same profile once after a garbled stream, with no understudy configured (#456)', async () => {
    const primary = makeProfile()
    const state = makeState(primary)

    mockStreamMessageImpl.mockImplementation(
      streamYielding([{ content: 'Second time lucky.' }, { done: true }]) as never
    )

    const result = await attemptHardErrorFailover({
      ...baseOpts(state, makeRepos([primary])),
      error: new Error('Upstream emitted malformed tool call data that could not be repaired.'),
    })

    expect(result.recovered).toBe(true)
    expect(mockStreamMessageImpl).toHaveBeenCalledTimes(1)
    expect(state.fullResponse).toBe('Second time lucky.')
    expect(state.effectiveProfile.id).toBe('p-primary')
    expect(state.routeVia).toBe('retry')
  })

  it('walks the chain when the same-profile retry after a garbled stream also fails', async () => {
    const primary = makeProfile({ fallbackProfileId: 'p-understudy' })
    const understudy = makeProfile({ id: 'p-understudy', name: 'Understudy', provider: 'OPENAI' })
    const state = makeState(primary)

    mockStreamMessageImpl
      .mockImplementationOnce((() => { throw new Error('malformed tool call data') }) as never)
      .mockImplementation(streamYielding([{ content: 'The understudy speaks.' }, { done: true }]) as never)

    const result = await attemptHardErrorFailover({
      ...baseOpts(state, makeRepos([primary, understudy])),
      error: new Error('Upstream emitted malformed tool call data that could not be repaired.'),
    })

    expect(result.recovered).toBe(true)
    expect(mockStreamMessageImpl).toHaveBeenCalledTimes(2)
    expect(state.effectiveProfile.id).toBe('p-understudy')
  })

  describe('after a garbled stream and a retry with nothing that can be kept (L414)', () => {
    const HALF_CALL = '<tool_call>{"name":"whisper","arguments":{"message":"Meet me'
    const filtered = { choices: [{ finish_reason: 'content_filter' }] }
    const finished = { choices: [{ finish_reason: 'stop' }] }
    const breaksOffAfter = (content: string) => async function* () {
      yield { content }
      throw new Error('503 Service Unavailable')
    }

    async function run(retry: unknown) {
      mockIsModerationFinishReason.mockImplementation((r) => r === 'content_filter')
      const shape = { provider: 'OPENAI', pseudoToolMode: 'simple-json' } as Partial<ConnectionProfile>
      const primary = makeProfile({ ...shape, fallbackProfileId: 'p-understudy' })
      const understudy = makeProfile({ ...shape, id: 'p-understudy', name: 'Understudy' })
      const state = makeState(primary)
      mockStreamMessageImpl
        .mockImplementationOnce(retry as never)
        .mockImplementation(streamYielding([{ content: 'The understudy speaks.' }, { done: true, rawResponse: finished }]) as never)
      const result = await attemptHardErrorFailover({
        ...baseOpts(state, makeRepos([primary, understudy])),
        resolvedToolMode: 'simple-json',
        error: new Error('Upstream emitted malformed tool call data that could not be repaired.'),
      })
      mockIsModerationFinishReason.mockImplementation(() => false)
      return { state, result, called: mockStreamMessageImpl.mock.calls.map(([o]) => (o.connectionProfile as ConnectionProfile).id) }
    }

    it.each([
      ['wrote only a call that the filter ended', streamYielding([{ content: HALF_CALL }, { done: true, rawResponse: filtered }])],
      ['wrote only white space', streamYielding([{ content: '\n ' }, { done: true, rawResponse: finished }])],
      ['broke off inside its only call', breaksOffAfter(HALF_CALL)],
    ])('asks the understudy when the retry %s', async (_label, retry) => {
      const { state, result, called } = await run(retry)
      expect(called).toEqual(['p-primary', 'p-understudy'])
      expect(result.recovered).toBe(true)
      expect(state.fullResponse).toBe('The understudy speaks.')
      expect(state.effectiveProfile.id).toBe('p-understudy')
    })

    it('stops at a retry that broke off after prose, and keeps it', async () => {
      const { state, result, called } = await run(breaksOffAfter(`She nods. ${HALF_CALL}`))
      expect(called).toEqual(['p-primary'])
      expect(result).toMatchObject({ recovered: false, partialKept: true })
      expect(state.fullResponse).toBe('She nods.')
    })
  })

  it('does not retry the same profile for an ordinary provider error', async () => {
    const primary = makeProfile()
    const state = makeState(primary)

    const result = await attemptHardErrorFailover({
      ...baseOpts(state, makeRepos([primary])),
      error: new Error('503 Service Unavailable'),
    })

    expect(result.recovered).toBe(false)
    expect(mockStreamMessageImpl).not.toHaveBeenCalled()
  })

  it('reports whether a tier replacement was ever offered', async () => {
    const primary = makeProfile({ fallbackProfileId: 'p-understudy', allowTierFallback: false })
    const understudy = makeProfile({ id: 'p-understudy', name: 'Understudy' })
    const spare = makeProfile({ id: 'p-spare', name: 'Spare', provider: 'GOOGLE' })
    const state = makeState(primary)

    mockStreamMessageImpl.mockImplementation(
      (() => { throw new Error('503 Service Unavailable') }) as never
    )

    const result = await attemptHardErrorFailover({
      ...baseOpts(state, makeRepos([primary, understudy, spare])),
      error: pluginError(PLUGIN_ERROR_CODES.AUTH, 'Invalid or missing API key'),
    })

    expect(result.tierPickWasOffered).toBe(false)
  })
})

/**
 * The route trail the walk leaves on the message: who was asked, in what order,
 * and why each one stepped aside. Distinct from `FallbackChainResult.attempts`,
 * which is the per-walk transient that feeds the error text.
 */
describe('attemptHardErrorFailover — the route trail', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockIsModerationFinishReason.mockReturnValue(false)
  })

  it('records the primary\'s failure and the understudy\'s answer', async () => {
    const primary = makeProfile({ fallbackProfileId: 'p-understudy' })
    const understudy = makeProfile({ id: 'p-understudy', name: 'Understudy', provider: 'OPENAI', modelName: 'gpt-5' })
    const state = makeState(primary)

    mockStreamMessageImpl.mockImplementation(
      streamYielding([{ content: 'The understudy speaks.' }, { done: true }]) as never
    )

    await attemptHardErrorFailover({
      ...baseOpts(state, makeRepos([primary, understudy])),
      error: pluginError(PLUGIN_ERROR_CODES.AUTH, 'Invalid or missing API key'),
    })

    expect(buildRouteTrail(state)).toEqual([
      expect.objectContaining({
        profileId: 'p-primary', profileName: 'Primary', provider: 'ANTHROPIC',
        modelName: 'claude-sonnet', via: 'primary', outcome: 'failed', trigger: 'auth',
      }),
      expect.objectContaining({
        profileId: 'p-understudy', profileName: 'Understudy', provider: 'OPENAI',
        modelName: 'gpt-5', via: 'understudy', outcome: 'answered',
      }),
    ])
  })

  it('keeps the trail\'s last entry in step with who the message will be attributed to', async () => {
    const primary = makeProfile({ fallbackProfileId: 'p-understudy' })
    const understudy = makeProfile({ id: 'p-understudy', name: 'Understudy', provider: 'OPENAI', modelName: 'gpt-5' })
    const state = makeState(primary)

    mockStreamMessageImpl.mockImplementation(
      streamYielding([{ content: 'ok' }, { done: true }]) as never
    )

    await attemptHardErrorFailover({
      ...baseOpts(state, makeRepos([primary, understudy])),
      error: pluginError(PLUGIN_ERROR_CODES.AUTH, 'Invalid or missing API key'),
    })

    const trail = buildRouteTrail(state)!
    const last = trail[trail.length - 1]
    expect(last.provider).toBe(state.effectiveProfile.provider)
    expect(last.modelName).toBe(state.effectiveProfile.modelName)
  })

  it('walks past a failing understudy to a tier pick, listing all three', async () => {
    const primary = makeProfile({ fallbackProfileId: 'p-understudy', allowTierFallback: true })
    const understudy = makeProfile({ id: 'p-understudy', name: 'Understudy', provider: 'OPENAI' })
    const spare = makeProfile({ id: 'p-spare', name: 'Spare', provider: 'GOOGLE' })
    const state = makeState(primary)

    mockStreamMessageImpl
      .mockImplementationOnce((() => { throw new Error('503 Service Unavailable') }) as never)
      .mockImplementationOnce(streamYielding([{ content: 'Third time lucky.' }, { done: true }]) as never)

    await attemptHardErrorFailover({
      ...baseOpts(state, makeRepos([primary, understudy, spare])),
      error: pluginError(PLUGIN_ERROR_CODES.AUTH, 'Invalid or missing API key'),
    })

    expect(buildRouteTrail(state)!.map((a) => [a.profileName, a.via, a.outcome])).toEqual([
      ['Primary', 'primary', 'failed'],
      ['Understudy', 'understudy', 'failed'],
      ['Spare', 'tier-pick', 'answered'],
    ])
  })

  it('records a key-less understudy as an auth failure carrying the resolver\'s reason', async () => {
    const primary = makeProfile({ fallbackProfileId: 'p-understudy', allowTierFallback: true })
    const understudy = makeProfile({ id: 'p-understudy', name: 'Understudy', apiKeyId: null })
    const spare = makeProfile({ id: 'p-spare', name: 'Spare', provider: 'GOOGLE' })
    const state = makeState(primary)

    mockStreamMessageImpl.mockImplementation(
      streamYielding([{ content: 'The spare speaks.' }, { done: true }]) as never
    )

    await attemptHardErrorFailover({
      ...baseOpts(state, makeRepos([primary, understudy, spare])),
      error: pluginError(PLUGIN_ERROR_CODES.AUTH, 'Invalid or missing API key'),
    })

    const keyless = buildRouteTrail(state)!.find((a) => a.profileName === 'Understudy')!
    expect(keyless).toMatchObject({ outcome: 'failed', trigger: 'auth', via: 'understudy' })
    expect(typeof keyless.detail).toBe('string')
    expect(keyless.detail!.length).toBeGreaterThan(0)
  })

  it('reads a provider\'s moderation finish reason as a refusal, with stated evidence', async () => {
    const primary = makeProfile({ fallbackProfileId: 'p-understudy' })
    const understudy = makeProfile({ id: 'p-understudy', name: 'Understudy' })
    const state = makeState(primary)

    mockStreamMessageImpl.mockImplementation(
      streamYielding([{ done: true, rawResponse: { choices: [{ finish_reason: 'content_filter' }] } }]) as never
    )
    // Only the understudy's empty body is classified here; the primary threw.
    // A stated reason only — the refusal classifier also asks about the
    // primary's thrown error, which carries no finish reason at all.
    mockIsModerationFinishReason.mockImplementation((r?: string | null) => !!r)

    await attemptHardErrorFailover({
      ...baseOpts(state, makeRepos([primary, understudy])),
      error: pluginError(PLUGIN_ERROR_CODES.AUTH, 'Invalid or missing API key'),
    })

    // Nobody answered, so the trail is only ever read by the log — but it still
    // has to name every profile that was asked.
    expect(buildRouteTrail(state)!.map((a) => [a.profileName, a.outcome])).toEqual([
      ['Primary', 'failed'],
      ['Understudy', 'refused'],
      // The composed "answered" row is the un-swapped primary: nobody answered.
      ['Primary', 'answered'],
    ])
    expect(state.routeFailures[1]).toMatchObject({
      outcome: 'refused', trigger: 'moderation-refusal', evidence: 'finish-reason',
      detail: 'finish_reason: content_filter',
    })
  })

  it('writes nothing at all when the failure was never fallback-eligible', async () => {
    const primary = makeProfile({ fallbackProfileId: 'p-understudy' })
    const understudy = makeProfile({ id: 'p-understudy', name: 'Understudy' })
    const state = makeState(primary)

    await attemptHardErrorFailover({
      ...baseOpts(state, makeRepos([primary, understudy])),
      error: new TokenLimitError('ANTHROPIC', 210311, 200000),
    })

    expect(buildRouteTrail(state)).toBeNull()
  })
})
