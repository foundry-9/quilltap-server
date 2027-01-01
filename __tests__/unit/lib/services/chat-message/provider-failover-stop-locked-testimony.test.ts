/**
 * Three rules of the Salon's failover walk, each driven through the real
 * provider-failover service (and, for the notice, the real `settleTurn`):
 *
 *  - The empty-reply notice keeps the refusing provider's testimony — its
 *    finish reason and refusal sentence — though the chain walk clears the
 *    stream buffers on its way out (bug 93, #640).
 *  - After the operator presses Stop, no further stand-in is called.
 *  - A refusal in a Locked chat stands: no uncensored retry and no fallback
 *    chain, so no understudy or tier pick ever sees the refused content.
 */
import { describe, it, expect, jest, beforeEach } from '@jest/globals'
import { fakeRepositories } from '@/__tests__/helpers/fake-repositories'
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

let turnStopped = false
jest.mock('@/lib/chat/turn-control', () => ({
  isCurrentTurnStopped: () => turnStopped,
  currentTurnStopSignal: () => undefined,
}))

jest.mock('@/lib/logging/create-logger', () => {
  const logger = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() })
  return { createServiceLogger: jest.fn(logger), createLogger: jest.fn(logger) }
})
jest.mock('@/lib/services/chat-message/tool-execution.service', () => ({
  detectToolCallsInResponse: (raw: unknown) => ((raw as { toolCalls?: unknown[] } | null)?.toolCalls ?? []),
  saveToolMessages: async () => ({ firstToolMessageId: null }),
}))
const turnDoneFrames: Array<Record<string, unknown>> = []
jest.mock('@/lib/services/chat-message/streaming.service', () => ({
  streamMessage: (opts: Record<string, unknown>) => scripted(opts),
  encodeContentChunk: (_e: unknown, text: string) => ({ content: text }),
  encodeStatusEvent: (_e: unknown, payload: unknown) => ({ status: payload }),
  encodeTurnDoneEvent: (_e: unknown, _s: unknown, payload: Record<string, unknown>) => {
    turnDoneFrames.push(payload)
    return new Uint8Array()
  },
  encodeHandAnsweredEvent: () => new Uint8Array(),
  encodeHostAnnouncementEvent: () => new Uint8Array(),
  safeEnqueue: (c: { enqueue: (x: unknown) => void }, x: unknown) => { c.enqueue(x); return true },
  applyReasoningChunk: () => undefined,
  flushReasoningSegment: () => undefined,
}))
jest.mock('@/lib/services/dangerous-content/understudy', () => ({
  resolveUncensoredTextUnderstudy: async () => null,
}))
jest.mock('@/lib/services/dangerous-content/current-state', () => ({
  readCurrentConciergeState: async (_c: unknown, snapshot?: string | null) => snapshot ?? 'moderated',
  readCurrentConciergeOnDuty: async (_u: unknown, snapshot: boolean) => snapshot,
}))
const announcements: Array<Record<string, unknown>> = []
jest.mock('@/lib/services/concierge-notifications/writer', () => ({
  postConciergeRefusalAnnouncement: async (a: Record<string, unknown>) => { announcements.push(a); return null },
}))
jest.mock('@/lib/services/dangerous-content/refusal-ledger', () => ({
  recordModerationRefusal: async () => ({ count: 1, switched: false }),
}))
jest.mock('@/lib/post-office/mailbox', () => ({ markMailAlertsDelivered: async () => undefined }))
jest.mock('@/lib/wardrobe/outfit-change-effects', () => ({ flushPendingWardrobeAnnouncements: async () => undefined }))
jest.mock('@/lib/inventory/equip-effects', () => ({ flushPendingInventoryAnnouncements: async () => undefined }))
jest.mock('@/lib/services/host-notifications/writer', () => ({
  postHostTurnPassAnnouncement: async () => null,
  postHostTurnYieldAnnouncement: async () => null,
}))

const { attemptHardErrorFailover, attemptEmptyResponseRecovery } =
  require('@/lib/services/chat-message/provider-failover.service') as typeof import('@/lib/services/chat-message/provider-failover.service')
const { settleTurn } =
  require('@/lib/services/chat-message/turn-outcome.service') as typeof import('@/lib/services/chat-message/turn-outcome.service')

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
const emptyQuietly = (sideEffect?: () => void) => async function* () { sideEffect?.() }
const REFUSAL_SENTENCE = 'I can\'t help with that request.'
const contentFilterRaw = () => ({ choices: [{ finish_reason: 'content_filter', message: { refusal: REFUSAL_SENTENCE } }] })
const contentFilter = () => async function* () { yield { done: true, rawResponse: contentFilterRaw() } }

function hardErrorOpts(state: StreamingState, profiles: ConnectionProfile[], o: Record<string, unknown> = {}) {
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
    controller: { enqueue: jest.fn() } as any,
    encoder: new TextEncoder(),
    ...o,
  }
}

function emptyRecoveryOpts(state: StreamingState, profiles: ConnectionProfile[], o: Record<string, unknown> = {}) {
  return {
    state, toolMessagesLength: 0, contentWasFlaggedDangerous: false,
    conciergePolicy: resolveConciergeSettings({ conciergeSettings: { enabled: false } } as any),
    connectionProfile: state.effectiveProfile,
    formattedMessages: [{ role: 'user' as const, content: 'Hello' }], modelParams: {},
    actualTools: ANTHROPIC_TOOLS, useNativeWebSearch: false, resolvedToolMode: 'native' as const,
    formatToolsFor: formatToolsForFixture, userId: 'u1', chatId: 'chat-1',
    character: { id: 'ch-1', name: 'Alice' }, controller: { enqueue: jest.fn() } as any,
    encoder: new TextEncoder(),
    repos: makeRepos(profiles) as any,
    fallbackContext: { dangerous: false, needsVision: false, needsTools: true },
    ...o,
  }
}

beforeEach(() => {
  streamCalls.length = 0
  streamScripts = []
  turnStopped = false
  turnDoneFrames.length = 0
  announcements.length = 0
})

describe('the empty-reply notice keeps the refusal testimony', () => {
  it('names the provider\'s refusal, not "try resending", after the chain walk clears the buffers', async () => {
    const primary = makeProfile({ provider: 'OPENAI', modelName: 'gpt-4.1' })
    const state = makeState(primary)
    ;(state as any).rawResponse = contentFilterRaw()
    streamScripts = [contentFilter()] // the same-provider retry refuses as well
    const recovery = await attemptEmptyResponseRecovery(emptyRecoveryOpts(state, [primary]) as any)
    expect(recovery.recovered).toBe(false)
    expect(recovery.chainFallbackAttempted).toBe(true)
    expect(recovery.refusalTestimony).toEqual({ finishReason: 'content_filter', refusalText: REFUSAL_SENTENCE })

    await settleTurn({
      repos: fakeRepositories({ chats: { findById: async () => null } }).container as any,
      chatId: 'chat-1',
      userId: 'u1',
      chat: { isPaused: false } as any,
      character: { id: 'ch-1', name: 'Alice', aliases: [] } as any,
      characterParticipant: { id: 'seat-1' } as any,
      isMultiCharacter: false,
      userParticipantId: null,
      offerYield: false,
      streaming: state,
      toolMessages: [],
      generatedImagePaths: [],
      toolContext: {},
      mailAlertsOwed: null,
      recovery,
      contentWasFlaggedDangerous: false,
      conciergePolicy: resolveConciergeSettings({ conciergeSettings: { enabled: false } } as any),
      finalizeReply: jest.fn(),
      controller: { enqueue: jest.fn() },
      encoder: new TextEncoder(),
    } as any)

    const done = turnDoneFrames.find((f) => f.outcome === 'empty')
    expect(done).toBeDefined()
    const reason = String(done!.emptyResponseReason)
    expect(reason).toContain(REFUSAL_SENTENCE)
    expect(reason).not.toMatch(/Please try resending/)
  })
})

describe('Stop between failover steps', () => {
  it('calls no further stand-in once the operator stops during the first', async () => {
    const primary = makeProfile({ fallbackProfileId: 'p-a', allowTierFallback: true })
    const a = makeProfile({ id: 'p-a', name: 'Understudy A', provider: 'OPENAI' })
    const b = makeProfile({ id: 'p-b', name: 'Tier B', provider: 'GOOGLE' })
    const state = makeState(primary)
    streamScripts = [emptyQuietly(() => { turnStopped = true }), answering('B should never be asked')]
    const result = await attemptHardErrorFailover(hardErrorOpts(state, [primary, a, b]))
    expect(calledIds()).toEqual(['p-a'])
    expect(result.recovered).toBe(false)
    expect(result.stopped).toBe(true)
  })

  it('calls nobody when Stop came before the walk began', async () => {
    const primary = makeProfile({ fallbackProfileId: 'p-a' })
    const a = makeProfile({ id: 'p-a', name: 'Understudy A', provider: 'OPENAI' })
    const state = makeState(primary)
    turnStopped = true
    const result = await attemptHardErrorFailover(hardErrorOpts(state, [primary, a]))
    expect(streamCalls).toHaveLength(0)
    expect(result.stopped).toBe(true)
  })

  it('stops the empty-reply recovery after a stopped same-provider retry', async () => {
    const primary = makeProfile({ fallbackProfileId: 'p-a' })
    const a = makeProfile({ id: 'p-a', name: 'Understudy A', provider: 'OPENAI' })
    const state = makeState(primary)
    streamScripts = [emptyQuietly(() => { turnStopped = true }), answering('A should never be asked')]
    const recovery = await attemptEmptyResponseRecovery(emptyRecoveryOpts(state, [primary, a]) as any)
    expect(calledIds()).toEqual(['p-primary'])
    expect(recovery.stopped).toBe(true)
  })
})

describe('a refusal in a Locked chat stands', () => {
  const lockedPolicy = () =>
    resolveConciergeSettings({ conciergeSettings: { enabled: true, uncensoredTextProfileId: 'p-unc' } } as any)

  it('walks no chain after a thrown refusal: no understudy, no tier pick', async () => {
    const primary = makeProfile({ fallbackProfileId: 'p-unc', allowTierFallback: true })
    const uncensored = makeProfile({ id: 'p-unc', name: 'Uncensored', provider: 'OPENROUTER', isDangerousCompatible: true })
    const other = makeProfile({ id: 'p-other', name: 'Other', provider: 'GOOGLE' })
    const state = makeState(primary)
    streamScripts = [answering('a stand-in answered the refused content')]
    const refusal = Object.assign(new Error('Request blocked by content policy'), { code: 'MODERATION_REJECTED' })
    const result = await attemptHardErrorFailover(hardErrorOpts(state, [primary, uncensored, other], {
      error: refusal,
      conciergeState: 'locked',
      conciergePolicy: lockedPolicy(),
    }))
    expect(streamCalls).toHaveLength(0)
    expect(result.recovered).toBe(false)
    expect(result.attempts).toHaveLength(1)
    expect(announcements.map((a) => a.kind)).toEqual(['refusal-not-permitted'])
  })

  it('walks no chain after a stated refusal in an empty reply', async () => {
    const primary = makeProfile({ fallbackProfileId: 'p-unc', allowTierFallback: true })
    const uncensored = makeProfile({ id: 'p-unc', name: 'Uncensored', provider: 'OPENROUTER', isDangerousCompatible: true })
    const state = makeState(primary)
    ;(state as any).rawResponse = contentFilterRaw()
    streamScripts = [contentFilter(), answering('a stand-in answered the refused content')]
    const recovery = await attemptEmptyResponseRecovery(emptyRecoveryOpts(state, [primary, uncensored], {
      conciergeState: 'locked',
      conciergePolicy: lockedPolicy(),
    }) as any)
    // Only the same-provider retry: the refusing profile itself.
    expect(calledIds()).toEqual(['p-primary'])
    expect(recovery.recovered).toBe(false)
    expect(recovery.chainFallbackAttempted).toBe(false)
    expect(recovery.refusalTestimony?.finishReason).toBe('content_filter')
    expect(announcements.map((a) => a.kind)).toEqual(['refusal-not-permitted'])
  })

  it('still walks the chain for an outage in a Locked chat', async () => {
    const primary = makeProfile({ fallbackProfileId: 'p-a' })
    const a = makeProfile({ id: 'p-a', name: 'Understudy A', provider: 'OPENAI' })
    const state = makeState(primary)
    streamScripts = [answering('the understudy covers the outage')]
    const result = await attemptHardErrorFailover(hardErrorOpts(state, [primary, a], {
      conciergeState: 'locked',
      conciergePolicy: lockedPolicy(),
    }))
    expect(result.recovered).toBe(true)
    expect(calledIds()).toEqual(['p-a'])
  })
})
