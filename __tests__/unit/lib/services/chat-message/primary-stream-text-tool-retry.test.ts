/**
 * #513: on Tool format Auto, a model the provider refuses native tools for is
 * retried once with text tools, and the refusal is remembered for an hour so
 * the next turn starts in Simple JSON.
 *
 * Real: `runPrimaryStream`, `resolveTurnToolSlate`, the tool-mode resolution,
 * `isToolUnsupportedError`, `checkModelSupportsTools` and the learned-refusal
 * map in `lib/llm/model-catalog.ts`. Stubbed: the provider (`streamMessage`,
 * which refuses any request that carries native tools, as Ollama does for a
 * model without tool calling), and `buildTools`, which answers
 * `modelSupportsNativeTools` from the real `checkModelSupportsTools` with the
 * arguments `buildTools` passes it (`build-tools-native-support.test.ts`
 * holds that passing). The orchestrator's rebuild through
 * `buildMessageContext` is stood in for by `promptFor`, which puts the
 * slate's `toolInstructions` in the system message as the context builder
 * does.
 */

import { runPrimaryStream } from '@/lib/services/chat-message/primary-stream.service'
import { resolveTurnToolSlate, type TurnToolSlate, type TurnToolSlateParams } from '@/lib/services/chat-message/turn-tools.service'
import { buildTools, streamMessage, type BuildToolsOptions } from '@/lib/services/chat-message/streaming.service'
import { SIMPLE_JSON_STOP } from '@/lib/services/chat-message/pseudo-tool.service'
import { checkModelSupportsTools } from '@/lib/tools/pseudo-tool-support'
import { clearNativeToolRefusals, NATIVE_TOOL_REFUSAL_TTL_MS } from '@/lib/llm/model-catalog'
import { attemptHardErrorFailover } from '@/lib/services/chat-message/provider-failover.service'
import { getConfigRequirements, getStaticModelInfo, hasModelCatalog } from '@/lib/plugins/provider-registry'

jest.mock('@/lib/logging/create-logger', () => {
  const logger = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() })
  return { createServiceLogger: jest.fn(logger), createLogger: jest.fn(logger) }
})

jest.mock('@/lib/services/chat-message/streaming.service', () => ({
  buildTools: jest.fn(),
  streamMessage: jest.fn(),
  toolNameOf: (tool: { function?: { name?: string }; name?: string }) => tool.function?.name || tool.name,
  encodeContentChunk: (_encoder: TextEncoder, text: string) => ({ contentChunk: text }),
  encodeStatusEvent: (_encoder: TextEncoder, payload: unknown) => ({ status: payload }),
  safeEnqueue: (controller: { enqueue: (chunk: unknown) => void }, chunk: unknown) => {
    controller.enqueue(chunk)
    return true
  },
  applyReasoningChunk: jest.fn(),
  flushReasoningSegment: jest.fn(),
}))

jest.mock('@/lib/services/chat-message/provider-failover.service', () => ({
  attemptHardErrorFailover: jest.fn(),
}))

jest.mock('@/lib/services/chat-message/recovery.service', () => ({
  attemptRequestLimitRecovery: jest.fn(),
}))

jest.mock('@/lib/services/chat-message/message-finalizer.service', () => ({
  saveAssistantMessage: jest.fn(),
}))

jest.mock('@/lib/plugins/provider-registry', () => ({
  getConfigRequirements: jest.fn(),
  getProviderMetadata: jest.fn(),
  getProviderModelCatalog: jest.fn(),
  getCharsPerToken: jest.fn(() => 4),
  getStaticModelInfo: jest.fn(),
  hasModelCatalog: jest.fn(),
  getProvider: jest.fn(),
}))

const WARDROBE_LIST = { type: 'function', function: { name: 'wardrobe_list', description: 'List outfits', parameters: {} } }
const PROFILE = {
  id: 'profile-ollama',
  name: 'Local',
  provider: 'OLLAMA',
  modelName: 'qwen-mini',
  baseUrl: 'http://localhost:11434',
  pseudoToolMode: 'auto',
  allowWebSearch: false,
}

function slateParams(over: Partial<TurnToolSlateParams> = {}): TurnToolSlateParams {
  return {
    repos: {
      chats: { update: jest.fn() },
      projectDocMountLinks: { findByProjectId: jest.fn(async () => []) },
      characters: { findAllRaw: jest.fn(async () => []) },
    } as never,
    chat: { id: 'chat-1', projectId: null, participants: [], disabledTools: [] } as never,
    userId: 'user-1',
    chatSettings: null,
    character: { id: 'char-1', name: 'Wren', systemTransparency: true } as never,
    profile: PROFILE as never,
    apiKey: '',
    imageProfileId: null,
    imageProfile: null,
    compressionEnabled: false,
    offerSubmitFinalResponse: false,
    isMultiCharacter: false,
    ...over,
  }
}

/** The system message carries the slate's tool rules, as `buildMessageContext` writes it. */
function promptFor(slate: TurnToolSlate) {
  return [
    { role: 'system', content: ['You are Wren.', slate.toolInstructions].filter(Boolean).join('\n\n') },
    { role: 'user', content: 'What are you wearing?' },
  ]
}

function primaryOptions(slate: TurnToolSlate, controller: { enqueue: jest.Mock }) {
  return {
    repos: {} as never,
    chatId: 'chat-1',
    userId: 'user-1',
    chat: { isPaused: false } as never,
    character: { id: 'char-1', name: 'Wren', aliases: [] } as never,
    characterParticipant: { id: 'cp-1' },
    userParticipantId: 'up-1',
    isMultiCharacter: false,
    formattedMessages: promptFor(slate) as never,
    modelParams: {},
    actualTools: slate.actualTools,
    useNativeWebSearch: slate.useNativeWebSearch,
    stop: slate.stopSequences,
    resolvedToolMode: slate.resolvedToolMode,
    formatToolsFor: slate.formatToolsFor,
    preGeneratedAssistantMessageId: 'msg-1',
    attachedFiles: [],
    connectionProfile: PROFILE as never,
    streaming: {
      fullResponse: '',
      effectiveProfile: PROFILE,
      effectiveApiKey: '',
      usage: null,
      cacheUsage: null,
      attachmentResults: null,
      rawResponse: null,
      hasStartedStreaming: false,
      routeFailures: [],
      routeVia: 'primary',
    } as never,
    controller: controller as never,
    encoder: new TextEncoder(),
    preservePartialOnError: jest.fn(async () => undefined),
  }
}

/** Every `streamMessage` call's options, in order. */
const sent: Array<{ tools?: unknown[]; stop?: string[]; messages: Array<{ role: string; content: string }> }> = []

describe('the text-tool retry (#513)', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    sent.length = 0
    clearNativeToolRefusals()

    // Ollama: no key, no live catalog, and a model its table does not list.
    jest.mocked(getConfigRequirements).mockReturnValue({ requiresApiKey: false, requiresBaseUrl: true } as never)
    jest.mocked(hasModelCatalog).mockReturnValue(false)
    jest.mocked(getStaticModelInfo).mockReturnValue([])

    jest.mocked(buildTools).mockImplementation(async (options: BuildToolsOptions) => ({
      tools: [WARDROBE_LIST],
      modelSupportsNativeTools: await checkModelSupportsTools(
        options.connectionProfile.provider,
        options.connectionProfile.modelName,
        options.userId,
        {
          baseUrl: options.connectionProfile.baseUrl,
          apiKey: options.apiKey,
          pseudoToolMode: options.connectionProfile.pseudoToolMode,
        },
      ),
      useNativeWebSearch: false,
      customToolEffects: new Map(),
      pluginToolEffects: new Map(),
      offer: { kind: 'offered', names: new Set(['wardrobe_list']) },
    }) as never)

    // The provider: refuses native tools, answers anything else.
    jest.mocked(streamMessage).mockImplementation(((options: (typeof sent)[number]) => {
      sent.push(options)
      return (async function* () {
        if (options.tools && options.tools.length > 0) {
          throw new Error('registry.ollama.ai/library/qwen-mini:latest does not support tools')
        }
        yield { content: 'A grey wool coat.' }
        yield { done: true, usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 } }
      })()
    }) as never)

    jest.mocked(attemptHardErrorFailover).mockResolvedValue({ recovered: false, attempts: [], tierPickWasOffered: false } as never)
  })

  it('a refused native call is retried once with Simple JSON, and the next turn starts in Simple JSON', async () => {
    const controller = { enqueue: jest.fn() }

    // Turn 1: nothing says this model lacks tool calling, so it is sent native tools.
    const firstSlate = await resolveTurnToolSlate(slateParams())
    expect(firstSlate.resolvedToolMode).toBe('native')
    expect(firstSlate.actualTools).toEqual([WARDROBE_LIST])

    const first = await runPrimaryStream(primaryOptions(firstSlate, controller))
    expect(first).toEqual({ retryWithTextTools: true })
    expect(sent).toHaveLength(1)
    // Never the old retry that dropped every tool.
    expect(sent.some(call => Array.isArray(call.tools) && call.tools.length === 0)).toBe(false)
    expect(controller.enqueue).toHaveBeenCalledWith({
      status: expect.objectContaining({ message: 'Retrying with text tools for Wren...' }),
    })

    // The retry: the slate as for a model without native tool calling.
    const retrySlate = await resolveTurnToolSlate(slateParams({ nativeToolsUnavailable: true }))
    expect(retrySlate.resolvedToolMode).toBe('simple-json')
    expect(retrySlate.actualTools).toEqual([])
    const retryOptions = primaryOptions(retrySlate, controller)
    const retried = await runPrimaryStream(retryOptions)
    expect(retried).toEqual({})
    expect(sent).toHaveLength(2)
    expect(sent[1].tools).toEqual([])
    expect(sent[1].stop).toEqual(SIMPLE_JSON_STOP)
    expect(sent[1].messages[0].content).toContain('<tool_call>')
    expect(sent[1].messages[0].content).toContain('wardrobe_list')
    expect((retryOptions.streaming as { fullResponse: string }).fullResponse).toBe('A grey wool coat.')

    // Turn 2: the refusal is remembered, so the turn starts in Simple JSON.
    const nextSlate = await resolveTurnToolSlate(slateParams())
    expect(nextSlate.resolvedToolMode).toBe('simple-json')
    expect(nextSlate.actualTools).toEqual([])
    expect(nextSlate.toolInstructions).toContain('<tool_call>')

    // An hour later the route is tried natively again.
    const now = Date.now()
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now + NATIVE_TOOL_REFUSAL_TTL_MS + 1)
    try {
      const laterSlate = await resolveTurnToolSlate(slateParams())
      expect(laterSlate.resolvedToolMode).toBe('native')
    } finally {
      clock.mockRestore()
    }
  })

  it('a profile set to Native is retried in Simple JSON too', async () => {
    const profile = { ...PROFILE, pseudoToolMode: 'native' } as never
    const firstSlate = await resolveTurnToolSlate(slateParams({ profile }))
    expect(firstSlate.resolvedToolMode).toBe('native')

    const retrySlate = await resolveTurnToolSlate(slateParams({ profile, nativeToolsUnavailable: true }))
    expect(retrySlate.resolvedToolMode).toBe('simple-json')
    expect(retrySlate.toolInstructions).toContain('<tool_call>')
  })

  it('a refusal on a turn that sent no native tools is not retried with text tools', async () => {
    const controller = { enqueue: jest.fn() }
    const textSlate = await resolveTurnToolSlate(slateParams({ nativeToolsUnavailable: true }))
    jest.mocked(streamMessage).mockImplementation((() => (async function* () {
      throw new Error('model does not support tools')
    })()) as never)

    await expect(runPrimaryStream(primaryOptions(textSlate, controller))).rejects.toThrow('does not support tools')
    expect(controller.enqueue).not.toHaveBeenCalledWith({
      status: expect.objectContaining({ message: 'Retrying with text tools for Wren...' }),
    })
  })
})
