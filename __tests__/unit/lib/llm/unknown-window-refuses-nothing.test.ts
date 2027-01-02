/**
 * An Ollama or llama.cpp profile that states no Max Context has the window its
 * server gives the model. Until the server has been asked that window is unknown, and
 * nothing is refused on a guess: every gate asks first. This holds in a process
 * that has just started, and in the job child, which starts with nothing learned.
 */

jest.mock('@/lib/services/llm-logging.service', () => ({ logLLMCall: jest.fn(async () => null) }))
jest.mock('@/lib/chat/tool-executor', () => ({ detectToolCalls: () => [] }))
jest.mock('@/lib/services/api-key.service', () => ({ resolveCheapLLMApiKey: jest.fn(async () => ({ ok: true, apiKey: '' })) }))
jest.mock('@/lib/background-jobs/activity-registry', () => ({ trackActivity: (_kind: string, fn: () => unknown) => fn() }))
jest.mock('@/lib/memory/cheap-llm-tasks/fallback', () => ({ buildCheapFallbackSelections: jest.fn(async () => []) }))
jest.mock('@/lib/llm/output-ceiling', () => ({ ...jest.requireActual('@/lib/llm/output-ceiling'), resolveLearnedWindow: async (provider: string) => ({ contextWindow: await mockCatalogWindow(provider), modelListed: null }) }))

/** The window a server's live catalog states; null when it states none or cannot be read. */
const mockCatalogWindow = jest.fn((_provider: string): number | null => null)

const sent = jest.fn()
jest.mock('@/lib/llm', () => {
  // The provider with the real door in front, as `withOutputCeiling` puts it.
  const door = (baseUrl: string, params: never) => baseUrl === LLAMA_URL ? params : jest.requireActual('@/lib/llm/ollama-window').fillOllamaNumCtx(baseUrl, params)
  return {
    createLLMProvider: async (_provider: string, baseUrl: string) => ({
      streamMessage: async function* (params: never) {
        sent(await door(baseUrl, params))
        yield { content: '{"ok":true}', done: true, usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } }
      },
      sendMessage: async (params: never) => {
        sent(await door(baseUrl, params))
        return { content: '{"ok":true}', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } }
      },
    }),
  }
})

import { selectionFromProfile } from '@/lib/llm/cheap-llm'
import { isContextWindowKnown, learnContextWindow, resolveContextWindow } from '@/lib/llm/model-context-data'
import { clearLocalServerWindowCache } from '@/lib/llm/local-server-window'
import { clearOllamaWindowCache } from '@/lib/llm/ollama-window'
import { executeCheapLLMTask } from '@/lib/memory/cheap-llm-tasks/core-execution'
import { streamMessage } from '@/lib/services/chat-message/streaming.service'
import { ContextWindowExceededError, fitHistoryToWindow, measureTurnFit, requestBudgetFor } from '@/lib/services/chat-message/turn-fit'
import { initializeProviderRegistry } from '@/lib/plugins/provider-registry'
import type { ConnectionProfile } from '@/lib/schemas/types'
import { scanBundledLocalProviders } from '../../../helpers/bundled-local-providers'

const LLAMA_URL = 'http://127.0.0.1:59998'
const profile = {
  id: 'p', name: 'Local', provider: 'OLLAMA', modelName: 'example-9b', baseUrl: 'http://127.0.0.1:59999', maxContext: null, parameters: {},
} as unknown as ConnectionProfile
/** About 6,700 tokens: more than an 8,192 window takes, and far less than 32,768. */
const LONG = [{ role: 'system', content: 'word '.repeat(1500) }, { role: 'user', content: 'word '.repeat(5200) }]

const stream = async (over: Partial<ConnectionProfile> = {}) => {
  for await (const _ of streamMessage({
    messages: LONG, connectionProfile: { ...profile, ...over }, apiKey: '', modelParams: {}, tools: [], useNativeWebSearch: false, userId: 'u', chatId: 'c',
  } as never)) { /* read to the end */ }
}
const task = () => executeCheapLLMTask(selectionFromProfile(profile), LONG as never, 'u', (content) => JSON.parse(content) as { ok: boolean }, 'summarize', 'c')
const known = () => isContextWindowKnown('OLLAMA', 'example-9b', profile)

const realFetch = global.fetch
let asked: string[] = []
/** An Ollama server whose own default window is `serverDefault`; null is one that does not answer. */
function server(serverDefault: number | null) {
  asked = []
  let loaded = false
  global.fetch = jest.fn(async (url: unknown) => {
    const path = new URL(String(url)).pathname
    asked.push(path)
    if (serverDefault === null) throw new Error('fetch failed')
    if (path === '/api/generate') loaded = true
    const body = path === '/api/show' ? { model_info: { 'example.context_length': 131072 } }
      : path === '/api/ps' ? { models: loaded ? [{ name: 'example-9b:latest', context_length: serverDefault }] : [] } : {}
    return { ok: true, status: 200, json: async () => body }
  }) as never
}

beforeEach(() => { clearOllamaWindowCache(); sent.mockClear() })
afterAll(() => { global.fetch = realFetch })

describe('a window that is larger than the guess', () => {
  beforeEach(() => server(32768))

  it('a long first request is sent, at the window the server gives', async () => {
    await stream()
    expect(sent.mock.calls[0][0].profileParameters.num_ctx).toBe(32768)
  })

  it('a long background task is sent, though nothing was learned when it was planned', async () => {
    expect(selectionFromProfile(profile).contextWindow).toBeUndefined()
    expect((await task()).success).toBe(true)
    expect(sent.mock.calls[0][0].profileParameters.num_ctx).toBe(32768)
    expect(selectionFromProfile(profile).contextWindow).toBe(32768)
  })

  it('a turn is planned against it from the start, and a long conversation is not trimmed to the guess', async () => {
    const conversation = [LONG[0], ...Array.from({ length: 20 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'word '.repeat(400) }))]
    await learnContextWindow('OLLAMA', 'example-9b', profile)
    expect(requestBudgetFor(profile).totalLimit).toBe(32768)
    expect(fitHistoryToWindow({ messages: conversation, toolSchemaTokens: 0, profile }).droppedMessages).toBe(0)
  })
})

describe('a window that is no larger', () => {
  it('refuses, once the server has said so', async () => {
    server(8192)
    await expect(stream()).rejects.toBeInstanceOf(ContextWindowExceededError)
    expect((await task()).success).toBe(false)
    expect(sent).not.toHaveBeenCalled()
    expect(known()).toBe(true)
  })

  it('refuses on a stated Max Context without asking', async () => {
    server(32768)
    await expect(stream({ maxContext: 8192 })).rejects.toBeInstanceOf(ContextWindowExceededError)
    expect(asked).toEqual([])
  })
})

describe('a server that cannot be asked', () => {
  beforeEach(() => server(null))

  it('leaves the window unknown, and refuses nothing', async () => {
    await stream()
    expect((await task()).success).toBe(true)
    expect(sent).toHaveBeenCalledTimes(2)
    expect(known()).toBe(false)
    expect(resolveContextWindow('OLLAMA', 'example-9b', profile)).toBe(8192)
    const fit = { messages: LONG, toolSchemaTokens: 0, budget: requestBudgetFor(profile) }
    expect(measureTurnFit({ ...fit, windowKnown: known() }).verdict).toBe('tight')
    expect(measureTurnFit(fit).verdict).toBe('over')
  })
})

it('a Stop ends the waiting for a model that is slow to load', async () => {
  global.fetch = jest.fn(() => new Promise(() => {})) as never
  const stop = new AbortController()
  const waiting = learnContextWindow('OLLAMA', 'example-9b', profile, stop.signal)
  stop.abort()
  await waiting
  expect(known()).toBe(false)
})

describe('a llama.cpp server, which fixes its window at launch (#993)', () => {
  const llama = { provider: 'LLAMA_CPP', baseUrl: LLAMA_URL } as Partial<ConnectionProfile>

  beforeAll(async () => {
    scanBundledLocalProviders()
    await initializeProviderRegistry([{
      metadata: { providerName: 'LLAMA_CPP', displayName: 'llama.cpp' },
      config: { requiresApiKey: false, requiresBaseUrl: true },
      text: { capabilities: {}, defaultContextWindow: 8192, getModelInfo: () => [], getModelCatalog: async () => [] },
    } as never])
  })
  beforeEach(() => clearLocalServerWindowCache())
  afterEach(() => mockCatalogWindow.mockReturnValue(null))
  afterAll(() => initializeProviderRegistry([]))

  it('a long first request is sent when the server holds more than 8,192', async () => {
    mockCatalogWindow.mockReturnValue(131072)
    await stream(llama)
    expect(sent).toHaveBeenCalledTimes(1)
    expect(requestBudgetFor({ ...profile, ...llama } as ConnectionProfile).totalLimit).toBe(131072)
  })

  it('a server that cannot be asked is never grounds to refuse', async () => {
    await stream(llama)
    expect(sent).toHaveBeenCalledTimes(1)
  })

  it('a server that states a small window is', async () => {
    mockCatalogWindow.mockReturnValue(8192)
    await expect(stream(llama)).rejects.toBeInstanceOf(ContextWindowExceededError)
    expect(sent).not.toHaveBeenCalled()
  })
})
