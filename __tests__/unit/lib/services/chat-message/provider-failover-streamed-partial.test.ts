/**
 * A stand-in that streams prose and then dies (#691).
 *
 * The operator has already read that prose, so it is the turn's reply, cut
 * short: no later stand-in may replace it (the saved reply would differ from
 * what the client showed) or be appended to it (the saved reply would be the
 * partial with a second answer glued on). Every stub here streams a chunk and
 * then throws — the shape the older tests, which failed before the first
 * chunk, never exercised.
 */
import { describe, it, expect, jest, beforeEach } from '@jest/globals'
import { ANTHROPIC_TOOLS, formatToolsForFixture } from '@/__tests__/helpers/failover-tools'
import { resolveConciergeSettings } from '@/lib/concierge/resolver'
import { PLUGIN_ERROR_CODES } from '@quilltap/plugin-sdk'
import { pluginError } from '@quilltap/plugin-sdk/runtime'
import type { ConnectionProfile } from '@/lib/schemas/types'
import type { StreamingState } from '@/lib/services/chat-message/types'

const streamCalls: Array<Record<string, unknown>> = []
let streamScripts: Array<() => AsyncGenerator<Record<string, unknown>>> = []
function scripted(opts: Record<string, unknown>): AsyncGenerator<Record<string, unknown>> {
  const idx = streamCalls.length
  streamCalls.push(opts)
  const script = streamScripts[idx]
  if (!script) throw new Error(`no script for stream call ${idx}`)
  return script()
}

jest.mock('@/lib/chat/turn-control', () => ({
  isCurrentTurnStopped: () => false,
  currentTurnStopSignal: () => undefined,
}))
jest.mock('@/lib/logging/create-logger', () => {
  const logger = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() })
  return { createServiceLogger: jest.fn(logger), createLogger: jest.fn(logger) }
})
jest.mock('@/lib/services/chat-message/tool-execution.service', () => ({
  detectToolCallsInResponse: (raw: unknown) => ((raw as { toolCalls?: unknown[] } | null)?.toolCalls ?? []),
}))
jest.mock('@/lib/services/chat-message/streaming.service', () => ({
  streamMessage: (opts: Record<string, unknown>) => scripted(opts),
  encodeContentChunk: (_e: unknown, text: string) => ({ content: text }),
  encodeStatusEvent: (_e: unknown, payload: unknown) => ({ status: payload }),
  safeEnqueue: (c: { enqueue: (x: unknown) => void }, x: unknown) => { c.enqueue(x); return true },
  applyReasoningChunk: () => undefined,
  flushReasoningSegment: () => undefined,
}))
let uncensoredUnderstudy: { profile: ConnectionProfile; apiKey: string } | null = null
jest.mock('@/lib/services/dangerous-content/understudy', () => ({
  resolveUncensoredTextUnderstudy: async () => uncensoredUnderstudy,
}))
jest.mock('@/lib/services/dangerous-content/current-state', () => ({
  readCurrentConciergeState: async (_c: unknown, snapshot?: string | null) => snapshot ?? 'moderated',
  readCurrentConciergeOnDuty: async (_u: unknown, snapshot: boolean) => snapshot,
}))
jest.mock('@/lib/services/concierge-notifications/writer', () => ({
  postConciergeRefusalAnnouncement: async () => null,
}))
jest.mock('@/lib/services/dangerous-content/refusal-ledger', () => ({
  recordModerationRefusal: async () => ({ count: 1, switched: false }),
}))

const { attemptHardErrorFailover, attemptEmptyResponseRecovery } =
  require('@/lib/services/chat-message/provider-failover.service') as typeof import('@/lib/services/chat-message/provider-failover.service')
const { buildRouteTrail } =
  require('@/lib/services/chat-message/route-trail') as typeof import('@/lib/services/chat-message/route-trail')

function makeProfile(o: Partial<ConnectionProfile> = {}): ConnectionProfile {
  return {
    id: 'p-primary', userId: 'u1', name: 'Primary', provider: 'ANTHROPIC',
    transport: 'api', courierDeltaMode: true, apiKeyId: 'k1', baseUrl: null,
    modelName: 'claude-sonnet', parameters: {}, isDefault: false, isCheap: false,
    allowWebSearch: false, useNativeWebSearch: false, allowToolUse: true,
    pseudoToolMode: 'auto', multiCharacterPrefill: null,
    fallbackProfileId: null, allowTierFallback: false,
    modelClass: 'Standard', maxContext: null, maxTokens: null,
    isDangerousCompatible: false, supportsImageUpload: false, tags: [], sortIndex: 0,
    totalTokens: 0, totalPromptTokens: 0, totalCompletionTokens: 0, messageCount: 0,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    ...o,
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

const calledIds = () => streamCalls.map((c) => (c.connectionProfile as ConnectionProfile).id)
const answering = (text: string) => async function* () { yield { content: text }; yield { done: true, rawResponse: { text } } }
const emptyQuietly = () => async function* () { yield { done: true, rawResponse: {} } }
/** Streams one paragraph the client sees, then the connection resets. */
const streamsThenDies = (text: string) => async function* () {
  yield { content: text }
  throw new Error('ECONNRESET: socket hang up')
}

/** Everything the client was sent as prose, in order. */
function clientProse(controller: { enqueue: jest.Mock }): string {
  return controller.enqueue.mock.calls
    .map((c) => c[0] as { content?: string })
    .filter((f) => typeof f?.content === 'string')
    .map((f) => f.content)
    .join('')
}

function hardErrorOpts(state: StreamingState, profiles: ConnectionProfile[], controller: { enqueue: jest.Mock }, o: Record<string, unknown> = {}) {
  return {
    state,
    error: pluginError(PLUGIN_ERROR_CODES.RATE_LIMIT, '429 Too Many Requests'),
    repos: makeRepos(profiles),
    context: { userId: 'u1', purpose: 'chat' as const, dangerous: false, needsVision: false, needsTools: true, alreadyTried: [] },
    formattedMessages: [{ role: 'user', content: 'Hello' }],
    modelParams: {},
    actualTools: ANTHROPIC_TOOLS,
    useNativeWebSearch: false,
    resolvedToolMode: 'native' as const,
    formatToolsFor: formatToolsForFixture,
    chatId: 'chat-1',
    character: { id: 'ch-1', name: 'Alice' },
    controller: controller as any,
    encoder: new TextEncoder(),
    ...o,
  }
}

function emptyRecoveryOpts(state: StreamingState, profiles: ConnectionProfile[], controller: { enqueue: jest.Mock }, o: Record<string, unknown> = {}) {
  return {
    state, toolMessagesLength: 0, contentWasFlaggedDangerous: false,
    conciergePolicy: resolveConciergeSettings({ conciergeSettings: { enabled: false } } as any),
    connectionProfile: state.effectiveProfile,
    formattedMessages: [{ role: 'user' as const, content: 'Hello' }], modelParams: {},
    actualTools: ANTHROPIC_TOOLS, useNativeWebSearch: false, resolvedToolMode: 'native' as const,
    formatToolsFor: formatToolsForFixture, userId: 'u1', chatId: 'chat-1',
    character: { id: 'ch-1', name: 'Alice' }, controller: controller as any,
    encoder: new TextEncoder(),
    repos: makeRepos(profiles) as any,
    fallbackContext: { dangerous: false, needsVision: false, needsTools: true },
    ...o,
  }
}

beforeEach(() => {
  streamCalls.length = 0
  streamScripts = []
  uncensoredUnderstudy = null
})

describe('the hard-error chain walk', () => {
  it('stops at a stand-in that streamed and then died, keeping its partial', async () => {
    const primary = makeProfile({ fallbackProfileId: 'p-a', allowTierFallback: true })
    const standInA = makeProfile({ id: 'p-a', name: 'Stand-in A', provider: 'OPENAI', modelName: 'gpt-4.1' })
    const standInB = makeProfile({ id: 'p-b', name: 'Stand-in B', provider: 'GOOGLE', modelName: 'gemini' })
    const state = makeState(primary)
    const controller = { enqueue: jest.fn() }
    streamScripts = [streamsThenDies('Marguerite set down the lamp. '), answering('A different answer entirely.')]

    const result = await attemptHardErrorFailover(hardErrorOpts(state, [primary, standInA, standInB], controller))

    expect(calledIds()).toEqual(['p-a'])
    expect(result.recovered).toBe(false)
    expect(result.partialKept).toBe(true)
    expect(state.fullResponse).toBe('Marguerite set down the lamp. ')
    // What will be saved is exactly what the client was shown.
    expect(clientProse(controller)).toBe(state.fullResponse)
    // The partial is credited to the stand-in that spoke it.
    expect(state.effectiveProfile.id).toBe('p-a')
    expect(result.attempts.map((a) => a.profileName)).toEqual(['Primary', 'Stand-in A'])
  })

  it('keeps the partial when the stand-in that died was the last in the chain', async () => {
    const primary = makeProfile({ fallbackProfileId: 'p-a' })
    const standInA = makeProfile({ id: 'p-a', name: 'Stand-in A', provider: 'OPENAI' })
    const state = makeState(primary)
    const controller = { enqueue: jest.fn() }
    streamScripts = [streamsThenDies('Half a thought')]

    const result = await attemptHardErrorFailover(hardErrorOpts(state, [primary, standInA], controller))

    expect(result.recovered).toBe(false)
    // Formerly reset to '' on exhaustion, though the operator watched it arrive.
    expect(state.fullResponse).toBe('Half a thought')
    expect(clientProse(controller)).toBe('Half a thought')
  })

  it('does not walk the chain after the uncensored understudy for a refusal streamed and died', async () => {
    const primary = makeProfile({ fallbackProfileId: 'p-a' })
    const standInA = makeProfile({ id: 'p-a', name: 'Stand-in A', provider: 'OPENAI' })
    const uncensored = makeProfile({ id: 'p-unc', name: 'Uncensored', provider: 'OPENAI', isDangerousCompatible: true })
    uncensoredUnderstudy = { profile: uncensored, apiKey: 'unc-key' }
    const state = makeState(primary)
    const controller = { enqueue: jest.fn() }
    streamScripts = [streamsThenDies('The uncensored desk began. '), answering('Chain answer.')]

    const result = await attemptHardErrorFailover(hardErrorOpts(state, [primary, standInA, uncensored], controller, {
      error: new Error('400 Your request was rejected as a result of our safety system.'),
      conciergePolicy: resolveConciergeSettings({ conciergeSettings: { enabled: true, uncensoredTextProfileId: 'p-unc' } } as any),
    }) as any)

    expect(result.attempts[0]?.trigger).toBe('moderation-refusal')
    expect(calledIds()).toEqual(['p-unc'])
    expect(result.recovered).toBe(false)
    expect(result.partialKept).toBe(true)
    expect(state.fullResponse).toBe('The uncensored desk began. ')
    expect(clientProse(controller)).toBe(state.fullResponse)
    expect(state.effectiveProfile.id).toBe('p-unc')
    expect(state.routeVia).toBe('concierge')
  })
})

describe('the empty-response recovery', () => {
  it('keeps the same-profile retry\'s partial and asks no one else to append to it', async () => {
    const primary = makeProfile({ fallbackProfileId: 'p-a' })
    const standInA = makeProfile({ id: 'p-a', name: 'Stand-in A', provider: 'OPENAI' })
    const uncensored = makeProfile({ id: 'p-unc', name: 'Uncensored', provider: 'OPENAI', isDangerousCompatible: true })
    uncensoredUnderstudy = { profile: uncensored, apiKey: 'unc-key' }
    const state = makeState(primary)
    const controller = { enqueue: jest.fn() }
    streamScripts = [streamsThenDies('The retry got this far'), answering('An uncensored answer.'), answering('A chain answer.')]

    const recovery = await attemptEmptyResponseRecovery(emptyRecoveryOpts(state, [primary, standInA, uncensored], controller, {
      conciergePolicy: resolveConciergeSettings({ conciergeSettings: { enabled: true, uncensoredTextProfileId: 'p-unc' } } as any),
    }) as any)

    expect(calledIds()).toEqual(['p-primary'])
    expect(recovery.uncensoredRetryAttempted).toBe(false)
    expect(recovery.chainFallbackAttempted).toBe(false)
    expect(recovery.recovered).toBe(false)
    // Formerly 'The retry got this farAn uncensored answer.'
    expect(state.fullResponse).toBe('The retry got this far')
    expect(clientProse(controller)).toBe(state.fullResponse)
    expect(state.routeVia).toBe('retry')
    expect(buildRouteTrail(state)?.at(-1)).toEqual(expect.objectContaining({ profileId: 'p-primary', via: 'retry' }))
  })

  it('keeps the uncensored understudy\'s partial and does not walk the chain', async () => {
    const primary = makeProfile({ fallbackProfileId: 'p-a' })
    const standInA = makeProfile({ id: 'p-a', name: 'Stand-in A', provider: 'OPENAI' })
    const uncensored = makeProfile({ id: 'p-unc', name: 'Uncensored', provider: 'OPENAI', isDangerousCompatible: true })
    uncensoredUnderstudy = { profile: uncensored, apiKey: 'unc-key' }
    const state = makeState(primary)
    const controller = { enqueue: jest.fn() }
    streamScripts = [emptyQuietly(), streamsThenDies('The understudy began. '), answering('A chain answer.')]

    const recovery = await attemptEmptyResponseRecovery(emptyRecoveryOpts(state, [primary, standInA, uncensored], controller, {
      conciergePolicy: resolveConciergeSettings({ conciergeSettings: { enabled: true, uncensoredTextProfileId: 'p-unc' } } as any),
    }) as any)

    expect(calledIds()).toEqual(['p-primary', 'p-unc'])
    expect(recovery.chainFallbackAttempted).toBe(false)
    expect(state.fullResponse).toBe('The understudy began. ')
    expect(clientProse(controller)).toBe(state.fullResponse)
    expect(state.effectiveProfile.id).toBe('p-unc')
    expect(state.routeVia).toBe('concierge')
  })

  it('keeps a chain stand-in\'s partial instead of replacing it with the next one\'s answer', async () => {
    const primary = makeProfile({ fallbackProfileId: 'p-a', allowTierFallback: true })
    const standInA = makeProfile({ id: 'p-a', name: 'Stand-in A', provider: 'OPENAI', modelName: 'gpt-4.1' })
    const standInB = makeProfile({ id: 'p-b', name: 'Stand-in B', provider: 'GOOGLE', modelName: 'gemini' })
    const state = makeState(primary)
    const controller = { enqueue: jest.fn() }
    streamScripts = [emptyQuietly(), streamsThenDies('Stand-in A said this much. '), answering('Stand-in B, uninvited.')]

    const recovery = await attemptEmptyResponseRecovery(emptyRecoveryOpts(state, [primary, standInA, standInB], controller) as any)

    expect(calledIds()).toEqual(['p-primary', 'p-a'])
    expect(recovery.chainFallbackAttempted).toBe(true)
    expect(recovery.recovered).toBe(false)
    expect(state.fullResponse).toBe('Stand-in A said this much. ')
    expect(clientProse(controller)).toBe(state.fullResponse)
    expect(state.effectiveProfile.id).toBe('p-a')
  })
})

// Half a call can hold the words of a whisper. The finalizer saves this text as
// it stands, so the markers have to be out before the recovery hands it back (L326).
describe('tool-call markers in a kept partial', () => {
  const primary = makeProfile({ fallbackProfileId: 'p-a' })
  const standInA = makeProfile({ id: 'p-a', name: 'Stand-in A', provider: 'OPENAI', pseudoToolMode: 'text-block' })
  const uncensored = makeProfile({ id: 'p-unc', name: 'Uncensored', provider: 'OPENAI', isDangerousCompatible: true, pseudoToolMode: 'text-block' })
  const HALF = 'She nods. [[whisper to="Ada"]]Meet me at the do'
  const conciergePolicy = resolveConciergeSettings({ conciergeSettings: { enabled: true, uncensoredTextProfileId: 'p-unc' } } as any)

  it.each([
    ['the same-profile retry', () => { streamScripts = [streamsThenDies(HALF)] }, {}, ['p-primary']],
    ['the uncensored understudy', () => {
      uncensoredUnderstudy = { profile: uncensored, apiKey: 'unc-key' }
      streamScripts = [emptyQuietly(), streamsThenDies(HALF)]
    }, { conciergePolicy }, ['p-primary', 'p-unc']],
    ['a chain stand-in', () => { streamScripts = [emptyQuietly(), streamsThenDies(HALF)] }, {}, ['p-primary', 'p-a']],
  ])('takes them out when %s breaks off inside a call', async (_label, script, more, called) => {
    script()
    const state = makeState(primary)
    const recovery = await attemptEmptyResponseRecovery(emptyRecoveryOpts(
      state, [primary, standInA, uncensored], { enqueue: jest.fn() }, { resolvedToolMode: 'text-block', ...more },
    ) as any)
    expect(calledIds()).toEqual(called)
    expect(recovery.recovered).toBe(false)
    expect(state.fullResponse).toBe('She nods.')
  })

  it('leaves no text at all when only half a call had arrived, and goes on to the next profile (L414)', async () => {
    const half = streamsThenDies('<tool_call>{"name":"whisper","arguments":{"message":"Meet me')
    const inJson = makeProfile({ ...standInA, pseudoToolMode: 'simple-json' })
    for (const [scripts, recovered, text] of [
      [[half, answering('She waits.')], true, 'She waits.'],
      [[half, half], false, ''],
    ] as const) {
      streamCalls.length = 0
      streamScripts = [...scripts]
      const state = makeState(primary)
      const recovery = await attemptEmptyResponseRecovery(emptyRecoveryOpts(
        state, [primary, inJson], { enqueue: jest.fn() }, { resolvedToolMode: 'simple-json' },
      ) as any)
      expect(calledIds()).toEqual(['p-primary', 'p-a'])
      expect(recovery.recovered).toBe(recovered)
      expect(state.fullResponse).toBe(text)
    }
  })
})
