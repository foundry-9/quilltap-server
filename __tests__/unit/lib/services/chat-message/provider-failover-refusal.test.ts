/**
 * A thrown text refusal reroutes like an empty one (Concierge overhaul, phase
 * 1): the refusal is recorded on the trail as a refusal, the uncensored
 * understudy is asked when the Concierge policy allows failover, and only then the profile's chain —
 * cleared for the content.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals'
import { formatToolsForFixture, toolsShapedFor } from '@/__tests__/helpers/failover-tools'

const mockStreamMessageImpl = jest.fn<(opts: Record<string, unknown>) => AsyncGenerator<any>>()
const mockResolveUnderstudy = jest.fn<(lookup: Record<string, unknown>) => Promise<unknown>>()
const mockAnnounce = jest.fn<(params: Record<string, unknown>) => Promise<null>>(async () => null)

jest.mock('@/lib/logging/create-logger', () => {
  const create = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() })
  return { createServiceLogger: create, createLogger: create }
})

// The answer predicate's tool-call half, read by the SDK's own parsers.
jest.mock('@/lib/services/chat-message/tool-execution.service', () => ({
  detectToolCallsInResponse: (raw: unknown, provider: string) => {
    const sdk = jest.requireActual('@quilltap/plugin-sdk/runtime') as typeof import('@quilltap/plugin-sdk/runtime')
    return provider === 'ANTHROPIC' ? sdk.parseAnthropicToolCalls(raw) : sdk.parseOpenAIToolCalls(raw)
  },
}))

jest.mock('@/lib/services/chat-message/streaming.service', () => ({
  streamMessage: (opts: Record<string, unknown>) => mockStreamMessageImpl(opts),
  encodeContentChunk: (_e: unknown, text: string) => text,
  encodeStatusEvent: (_e: unknown, payload: unknown) => payload,
  safeEnqueue: jest.fn(),
  applyReasoningChunk: jest.fn(),
  flushReasoningSegment: jest.fn(),
}))

jest.mock('@/lib/services/dangerous-content/understudy', () => ({
  resolveUncensoredTextUnderstudy: (lookup: Record<string, unknown>) => mockResolveUnderstudy(lookup),
}))

const mockReadCurrentConciergeState = jest.fn(async (_chatId: unknown, snapshot?: string | null) => snapshot ?? 'moderated')
const mockReadCurrentConciergeOnDuty = jest.fn(async (_userId: unknown, snapshot: boolean) => snapshot)
jest.mock('@/lib/services/dangerous-content/current-state', () => ({
  readCurrentConciergeState: (chatId: unknown, snapshot?: string | null) => mockReadCurrentConciergeState(chatId, snapshot),
  readCurrentConciergeOnDuty: (userId: unknown, snapshot: boolean) => mockReadCurrentConciergeOnDuty(userId, snapshot),
}))

jest.mock('@/lib/services/concierge-notifications/writer', () => ({
  postConciergeRefusalAnnouncement: (params: Record<string, unknown>) => mockAnnounce(params),
}))

const { attemptEmptyResponseRecovery, attemptHardErrorFailover } =
  require('@/lib/services/chat-message/provider-failover.service') as typeof import('@/lib/services/chat-message/provider-failover.service')
const { buildRouteTrail } =
  require('@/lib/services/chat-message/route-trail') as typeof import('@/lib/services/chat-message/route-trail')

import type { ConnectionProfile } from '@/lib/schemas/types'
import type { StreamingState } from '@/lib/services/chat-message/types'
import { resolveConciergeSettings, type ResolvedConciergePolicy } from '@/lib/concierge/resolver'

function makeProfile(overrides: Partial<ConnectionProfile> = {}): ConnectionProfile {
  return {
    id: 'p-primary', userId: 'u1', name: 'Primary', provider: 'OPENAI',
    transport: 'api', courierDeltaMode: true, apiKeyId: 'k1', baseUrl: null,
    modelName: 'gpt-4o', parameters: {}, isDefault: false, isCheap: false,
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

function makeState(profile: ConnectionProfile): StreamingState {
  return {
    fullResponse: '', effectiveProfile: profile, effectiveApiKey: 'primary-key',
    usage: null, cacheUsage: null, attachmentResults: null, rawResponse: null,
    hasStartedStreaming: false, routeFailures: [], routeVia: 'primary',
    reasoningContent: '', reasoningSegments: [], reasoningFlushedLen: 0,
  } as unknown as StreamingState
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

function answering(text: string) {
  return async function* () {
    yield { content: text }
    yield { done: true }
  }
}

/** On duty, Moderated: a refusal may fail over to the uncensored desk. */
const autoRoute = resolveConciergeSettings({ conciergeSettings: { enabled: true } } as any)
/** Off duty: no failover. */
const offDuty = resolveConciergeSettings({ conciergeSettings: { enabled: false } } as any)

function opts(state: StreamingState, profiles: ConnectionProfile[], error: unknown, conciergePolicy?: ResolvedConciergePolicy) {
  return {
    state,
    error,
    conciergePolicy,
    repos: makeRepos(profiles),
    context: {
      userId: 'u1', purpose: 'chat' as const, dangerous: false,
      needsVision: false, needsTools: false, alreadyTried: [],
    },
    formattedMessages: [{ role: 'user', content: 'a portrait in a bikini' }],
    modelParams: {},
    actualTools: toolsShapedFor('OPENAI'),
    resolvedToolMode: 'native' as const,
    formatToolsFor: formatToolsForFixture,
    useNativeWebSearch: false,
    chatId: 'chat-1',
    character: { id: 'ch-1', name: 'Alice' },
    controller: { enqueue: jest.fn() } as any,
    encoder: new TextEncoder(),
  }
}

const policyError = () => Object.assign(
  new Error('400 Your request was rejected as a result of our safety system.'),
  { status: 400, code: 'content_policy_violation' },
)

describe('attemptHardErrorFailover — thrown refusals', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('records the refusal, asks the uncensored understudy first, and credits the Concierge', async () => {
    const primary = makeProfile({ fallbackProfileId: 'p-understudy' })
    const chainUnderstudy = makeProfile({ id: 'p-understudy', name: 'Understudy' })
    const uncensored = makeProfile({ id: 'p-uncensored', name: 'Frank Desk', provider: 'GROK', isDangerousCompatible: true })
    const state = makeState(primary)
    mockResolveUnderstudy.mockResolvedValue({ profile: uncensored, apiKey: 'sk-frank' })
    mockStreamMessageImpl.mockImplementation(answering('Here she is.') as never)

    const result = await attemptHardErrorFailover(opts(state, [primary, chainUnderstudy, uncensored], policyError(), autoRoute))

    expect(result.recovered).toBe(true)
    expect(state.effectiveProfile.id).toBe('p-uncensored')
    expect(state.fullResponse).toBe('Here she is.')
    // The chain's own understudy was never called: the uncensored desk answered first.
    expect(mockStreamMessageImpl).toHaveBeenCalledTimes(1)
    expect(mockResolveUnderstudy).toHaveBeenCalledWith(expect.objectContaining({
      exclude: expect.arrayContaining(['p-primary']),
    }))
    expect(buildRouteTrail(state)!.map((a) => [a.profileName, a.via, a.outcome, a.trigger, a.evidence])).toEqual([
      ['Primary', 'primary', 'refused', 'moderation-refusal', 'provider-code'],
      ['Frank Desk', 'concierge', 'answered', undefined, undefined],
    ])
  })

  it('walks the chain, cleared for the content, when the uncensored understudy also fails', async () => {
    const primary = makeProfile({ fallbackProfileId: 'p-understudy' })
    const chainUnderstudy = makeProfile({ id: 'p-understudy', name: 'Understudy' })
    const uncensored = makeProfile({ id: 'p-uncensored', name: 'Frank Desk' })
    const state = makeState(primary)
    mockResolveUnderstudy.mockResolvedValue({ profile: uncensored, apiKey: 'sk-frank' })
    let call = 0
    mockStreamMessageImpl.mockImplementation(((_o: Record<string, unknown>) => {
      call += 1
      if (call === 1) {
        return (async function* () { throw new Error('503 Service Unavailable') })()
      }
      return answering('The understudy obliges.')()
    }) as never)

    const result = await attemptHardErrorFailover(opts(state, [primary, chainUnderstudy, uncensored], policyError(), autoRoute))

    expect(result.recovered).toBe(true)
    expect(state.effectiveProfile.id).toBe('p-understudy')
    expect(buildRouteTrail(state)!.map((a) => [a.profileName, a.outcome])).toEqual([
      ['Primary', 'refused'],
      ['Frank Desk', 'failed'],
      ['Understudy', 'answered'],
    ])
  })

  it('announces refusal-no-understudy when there is nobody to ask, then walks the chain', async () => {
    const primary = makeProfile()
    const state = makeState(primary)
    mockResolveUnderstudy.mockResolvedValue(null)

    const result = await attemptHardErrorFailover(opts(state, [primary], policyError(), autoRoute))

    expect(result.recovered).toBe(false)
    expect(mockAnnounce).toHaveBeenCalledWith(expect.objectContaining({
      chatId: 'chat-1',
      kind: 'refusal-no-understudy',
      details: expect.objectContaining({ purpose: 'text', refusingProvider: 'OPENAI' }),
    }))
  })

  it('does not ask the uncensored desk when the Concierge was sent off duty mid-turn', async () => {
    const primary = makeProfile()
    const state = makeState(primary)
    mockReadCurrentConciergeOnDuty.mockResolvedValueOnce(false)

    await attemptHardErrorFailover(opts(state, [primary], policyError(), autoRoute))

    expect(mockReadCurrentConciergeOnDuty).toHaveBeenCalledWith('u1', true)
    expect(mockResolveUnderstudy).not.toHaveBeenCalled()
  })

  it('does not ask the uncensored desk when the policy does not allow failover', async () => {
    const primary = makeProfile()
    const state = makeState(primary)

    await attemptHardErrorFailover(opts(state, [primary], policyError(), offDuty))

    expect(mockResolveUnderstudy).not.toHaveBeenCalled()
    expect(state.routeFailures[0]).toMatchObject({ outcome: 'refused', trigger: 'moderation-refusal' })
  })

  it('reads the state at refusal time: a chat locked while the provider was thinking is not rerouted', async () => {
    const primary = makeProfile()
    const state = makeState(primary)
    mockReadCurrentConciergeState.mockResolvedValueOnce('locked')

    await attemptHardErrorFailover({ ...opts(state, [primary], policyError(), autoRoute), conciergeState: 'moderated' })

    expect(mockReadCurrentConciergeState).toHaveBeenCalledWith('chat-1', 'moderated')
    expect(mockResolveUnderstudy).not.toHaveBeenCalled()
    expect(mockAnnounce).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'refusal-not-permitted',
      details: expect.objectContaining({ reason: 'locked' }),
    }))
  })

  it('never asks the uncensored desk on a Locked chat, even with the Concierge on duty, and says why', async () => {
    const primary = makeProfile()
    const state = makeState(primary)

    await attemptHardErrorFailover({ ...opts(state, [primary], policyError(), autoRoute), conciergeState: 'locked' })

    expect(mockResolveUnderstudy).not.toHaveBeenCalled()
    expect(mockAnnounce).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'refusal-not-permitted',
      details: expect.objectContaining({ purpose: 'text', reason: 'locked' }),
    }))
    expect(state.routeFailures[0]).toMatchObject({ outcome: 'refused', trigger: 'moderation-refusal' })
  })
})

// The tool loops refuse every call of a reply that a filter ended, and a call
// nobody can read. Such a reply with no prose is no answer from a stand-in
// either: taken for one, it ends the walk, and the turn closes empty (L325).
describe('a stand-in whose reply holds nothing but calls that will be refused', () => {
  const HALF_JSON = '<tool_call>{"name":"whisper","arguments":{"message":"Meet me at the do'
  const HALF_BLOCK = '[[whisper to="Ada"]]Meet me at the do'
  type Reply = { text?: string; raw: unknown }

  const openAICall = (args: string) => ({ id: 'c1', type: 'function', function: { name: 'whisper', arguments: args } })
  const openAI = (finish: string | null, ...tool_calls: unknown[]) => ({ choices: [{ finish_reason: finish, message: { tool_calls } }] })
  const anthropic = (stop_reason: string, block: Record<string, unknown>) => ({
    type: 'message', stop_reason, content: [{ type: 'tool_use', id: 't1', name: 'whisper', input: {}, ...block }],
  })
  const filtered = openAI('content_filter')

  function script(...replies: Reply[]) {
    let call = 0
    mockStreamMessageImpl.mockImplementation((() => {
      const reply = replies[call++]
      return (async function* () {
        if (reply.text) yield { content: reply.text }
        yield { done: true, rawResponse: reply.raw }
      })()
    }) as never)
  }
  const called = () => mockStreamMessageImpl.mock.calls.map(([o]) => (o.connectionProfile as ConnectionProfile).id)

  function setUp(mode: 'native' | 'simple-json' | 'text-block', provider: string) {
    const shape = { provider, pseudoToolMode: mode === 'native' ? 'auto' : mode } as Partial<ConnectionProfile>
    const primary = makeProfile({ ...shape, fallbackProfileId: 'p-understudy' })
    const uncensored = makeProfile({ ...shape, id: 'p-uncensored', name: 'Frank Desk', isDangerousCompatible: true })
    const understudy = makeProfile({ ...shape, id: 'p-understudy', name: 'Understudy' })
    const state = makeState(primary)
    state.rawResponse = filtered
    mockResolveUnderstudy.mockResolvedValue({ profile: uncensored, apiKey: 'sk-frank' })
    const base = { ...opts(state, [primary, uncensored, understudy], policyError(), autoRoute), resolvedToolMode: mode }
    const recover = () => attemptEmptyResponseRecovery({
      ...base, toolMessagesLength: 0, contentWasFlaggedDangerous: false, connectionProfile: primary,
      userId: 'u1', conciergePolicy: autoRoute,
      fallbackContext: { dangerous: false, needsVision: false, needsTools: false },
    } as any)
    return { state, base, recover }
  }

  beforeEach(() => {
    jest.clearAllMocks()
  })

  it.each<[string, 'native' | 'simple-json' | 'text-block', string, Reply]>([
    ['half a Simple JSON call', 'simple-json', 'OPENAI', { text: HALF_JSON, raw: filtered }],
    ['half a text block', 'text-block', 'OPENAI', { text: HALF_BLOCK, raw: filtered }],
    ['a whole native call', 'native', 'OPENAI', { raw: openAI('content_filter', openAICall('{"message":"Meet me"}')) }],
    ['an Anthropic call cut short', 'native', 'ANTHROPIC', { raw: anthropic('refusal', {}) }],
    ['an Anthropic call nobody can read', 'native', 'ANTHROPIC', { raw: anthropic('tool_use', { input_unreadable: true }) }],
  ])('asks the uncensored profile and then the chain when each reply is %s', async (_label, mode, provider, reply) => {
    const { state, recover } = setUp(mode, provider)
    script(reply, reply, { text: 'She nods.', raw: openAI('stop') })

    const recovery = await recover()

    expect(called()).toEqual(['p-primary', 'p-uncensored', 'p-understudy'])
    expect(recovery).toMatchObject({ recovered: true, uncensoredRetryAttempted: true, chainFallbackAttempted: true })
    expect(state.fullResponse).toBe('She nods.')
  })

  // A native turn was taught no text format, so its passes keep an open block as
  // prose (L377), and a stand-in's reply is read by the same rule.
  it('takes half a text block in a native turn for prose, as the text passes do', async () => {
    const { state, recover } = setUp('native', 'OPENAI')
    script({ text: HALF_BLOCK, raw: filtered })

    expect((await recover()).recovered).toBe(true)
    expect(called()).toEqual(['p-primary'])
    expect(state.fullResponse).toBe(HALF_BLOCK)
  })

  it('leaves none of the refused text in front of the next stand-in\'s answer, and records each refusal', async () => {
    const { state, recover } = setUp('simple-json', 'OPENAI')
    script({ text: HALF_JSON, raw: filtered }, { text: 'She nods.', raw: openAI('stop') })

    expect((await recover()).recovered).toBe(true)
    expect(state.fullResponse).toBe('She nods.')
    expect(buildRouteTrail(state)!.map((a) => [a.profileName, a.via, a.outcome])).toEqual([
      ['Primary', 'primary', 'refused'],
      ['Primary', 'retry', 'refused'],
      ['Frank Desk', 'concierge', 'answered'],
    ])
  })

  it('leaves nothing when every one of them is filtered', async () => {
    const { state, recover } = setUp('text-block', 'OPENAI')
    const reply = { text: HALF_BLOCK, raw: filtered }
    script(reply, reply, reply)

    expect((await recover()).recovered).toBe(false)
    expect(called()).toEqual(['p-primary', 'p-uncensored', 'p-understudy'])
    expect(state.fullResponse).toBe('')
  })

  it('does the same after a thrown refusal', async () => {
    const { state, base } = setUp('simple-json', 'OPENAI')
    const reply = { text: HALF_JSON, raw: filtered }
    script(reply, reply)

    const result = await attemptHardErrorFailover(base as any)
    expect(called()).toEqual(['p-uncensored', 'p-understudy'])
    expect(result.recovered).toBe(false)
    expect(state.fullResponse).toBe('')
  })

  it.each<[string, 'native' | 'simple-json' | 'text-block', Reply]>([
    ['prose beside a filtered call', 'simple-json', { text: `She nods. ${HALF_JSON}`, raw: filtered }],
    ['a finished Simple JSON call', 'simple-json', { text: '<tool_call>{"name":"rng","arguments":{}}', raw: openAI('stop') }],
    ['a finished text block', 'text-block', { text: '[[rng type="d6"/]]', raw: openAI('stop') }],
    ['one readable native call beside a broken one', 'native', { raw: openAI('tool_calls', openAICall('{"me'), { ...openAICall('{}'), id: 'c2' }) }],
    ['a call cut off at the output limit, which the loop answers', 'native', { raw: openAI('length', openAICall('{"me')) }],
  ])('still takes %s for an answer', async (_label, mode, reply) => {
    const { state, recover } = setUp(mode, 'OPENAI')
    script(reply)

    expect((await recover()).recovered).toBe(true)
    expect(called()).toEqual(['p-primary'])
    expect(state.fullResponse).toBe(reply.text ?? '')
  })
})
