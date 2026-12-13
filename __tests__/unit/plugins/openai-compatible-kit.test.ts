/**
 * @jest-environment node
 *
 * The OpenAI-style kit of refactor-4-17-first-party-plugins.md §5.7 and §5.8,
 * beyond what the stream-parity fixtures prove:
 *
 * - `openAIClient` gives a non-chat call its kind's budget with no retries,
 *   and a chat turn its own budget (no retries) or five minutes with the
 *   SDK's two retries; the Quilltap User-Agent always.
 * - Batch D's key checks and model lists settle at the `keyCheck` and
 *   `modelList` budgets (15 s, no retries) where they had five minutes and
 *   two retries.
 * - `normalizeCacheUsage` is the one subtraction.
 * - `toModerationRejection` maps a refusal by code, wording or pattern and
 *   leaves every other error as thrown.
 * - A tool call with no name is dropped with a debug log.
 */

jest.mock('openai', () => {
  const OpenAI = jest.fn()
  return { __esModule: true, default: OpenAI, OpenAI }
})

import OpenAI from 'openai'
import { PLUGIN_ERROR_CODES } from '@quilltap/plugin-sdk'
import {
  callBudgetMs,
  getQuilltapUserAgent,
  normalizeCacheUsage,
  toModerationRejection,
} from '@quilltap/plugin-sdk/runtime'
import { OpenAICompatibleProvider, openAIClient } from '@quilltap/plugin-sdk/openai-compatible'
import { mockHangingSdkCall } from '../../helpers/hanging-sdk-call'
import { plugin as deepseekPlugin } from '@/plugins/dist/qtap-plugin-deepseek/index'
import { plugin as nanogptPlugin } from '@/plugins/dist/qtap-plugin-nanogpt/index'
import { plugin as zaiPlugin } from '@/plugins/dist/qtap-plugin-z-ai/index'
import { plugin as openaiCompatiblePlugin } from '@/plugins/dist/qtap-plugin-openai-compatible/index'

const MockOpenAI = OpenAI as unknown as jest.Mock

beforeEach(() => {
  MockOpenAI.mockReset()
  MockOpenAI.mockImplementation((options: Record<string, unknown>) => ({ options }))
})

describe('openAIClient', () => {
  const optionsOf = (call: Parameters<typeof openAIClient>[0]['call']) => {
    openAIClient({ apiKey: 'k', baseURL: 'https://api.example.test/v1', call, headers: { 'X-Title': 'Quilltap' } })
    return MockOpenAI.mock.calls.at(-1)?.[0] as Record<string, unknown>
  }

  it('gives a non-chat call its kind’s budget and no retries', () => {
    for (const kind of ['keyCheck', 'modelList', 'embedding', 'image', 'search', 'imageDownload', 'moderation'] as const) {
      expect(optionsOf(kind)).toEqual({
        apiKey: 'k',
        baseURL: 'https://api.example.test/v1',
        defaultHeaders: { 'User-Agent': getQuilltapUserAgent(), 'X-Title': 'Quilltap' },
        timeout: callBudgetMs(kind),
        maxRetries: 0,
      })
    }
  })

  it('gives a chat turn its own budget with no retries, or five minutes and two retries', () => {
    expect(optionsOf({ requestTimeoutMs: 45_000 })).toMatchObject({ timeout: 45_000, maxRetries: 0 })
    expect(optionsOf({})).toMatchObject({ timeout: 300_000, maxRetries: 2 })
    expect(optionsOf({ requestTimeoutMs: undefined })).toMatchObject({ timeout: 300_000, maxRetries: 2 })
  })

  it('leaves out the base URL when given none', () => {
    openAIClient({ apiKey: 'k', call: 'keyCheck' })
    expect(MockOpenAI.mock.calls[0][0]).not.toHaveProperty('baseURL')
  })
})

describe('batch D key checks and model lists settle at the table’s budgets', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    MockOpenAI.mockImplementation((options: { timeout?: number; maxRetries?: number } = {}) => {
      const hang = () => mockHangingSdkCall(options.timeout ?? 600_000, (options.maxRetries ?? 2) + 1)
      return { models: { list: hang } }
    })
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  async function settlesAt(run: () => Promise<unknown>, budgetMs: number): Promise<unknown> {
    let settled = false
    let value: unknown
    const done = run().then(
      (v) => {
        settled = true
        value = v
      },
      () => {
        settled = true
      }
    )
    await jest.advanceTimersByTimeAsync(budgetMs - 1)
    expect(settled).toBe(false)
    await jest.advanceTimersByTimeAsync(1)
    expect(settled).toBe(true)
    await done
    return value
  }

  it.each([
    ['DeepSeek', deepseekPlugin],
    ['Z.AI', zaiPlugin],
    ['OpenAI-compatible', openaiCompatiblePlugin],
  ])('%s key check answers false at 15 s', async (_name, plugin) => {
    expect(await settlesAt(() => plugin.validateApiKey('k', 'http://localhost:8080/v1'), callBudgetMs('keyCheck'))).toBe(false)
  })

  it.each([
    ['DeepSeek', deepseekPlugin],
    ['NanoGPT', nanogptPlugin],
    ['Z.AI', zaiPlugin],
    ['OpenAI-compatible', openaiCompatiblePlugin],
  ])('%s model list falls back at 15 s', async (_name, plugin) => {
    await settlesAt(() => plugin.text!.getAvailableModels('k', 'http://localhost:8080/v1'), callBudgetMs('modelList'))
  })
})

describe('NanoGPT’s key check takes the keyCheck budget', () => {
  const originalFetch = global.fetch
  afterEach(() => {
    global.fetch = originalFetch
    jest.restoreAllMocks()
  })

  it('asks /usage under a 15 s signal', async () => {
    const timeouts: number[] = []
    const realTimeout = AbortSignal.timeout.bind(AbortSignal)
    jest.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
      timeouts.push(ms)
      return realTimeout(ms)
    })
    global.fetch = jest.fn(async () => new Response('{}', { status: 200 })) as unknown as typeof fetch
    await expect(nanogptPlugin.validateApiKey('k')).resolves.toBe(true)
    expect(timeouts).toEqual([callBudgetMs('keyCheck')])
  })
})

describe('normalizeCacheUsage', () => {
  it('leaves usage alone with no cache counts', () => {
    expect(normalizeCacheUsage({ prompt: 100, completion: 20, total: 120 })).toEqual({
      usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 },
    })
  })

  it('takes cache reads out of prompt and total, and reports them', () => {
    expect(normalizeCacheUsage({ prompt: 100, completion: 20, total: 120, cacheReads: 80 })).toEqual({
      usage: { promptTokens: 20, completionTokens: 20, totalTokens: 40 },
      cacheUsage: { cacheReadInputTokens: 80, cachedTokens: 80 },
    })
  })

  it('reports cache writes without subtracting them', () => {
    expect(normalizeCacheUsage({ prompt: 100, completion: 20, total: 120, cacheWrites: 30 })).toEqual({
      usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 },
      cacheUsage: { cacheCreationInputTokens: 30 },
    })
  })

  it('never goes below zero, and reads missing or negative counts as none', () => {
    expect(normalizeCacheUsage({ prompt: 10, total: 10, cacheReads: 50 })).toEqual({
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      cacheUsage: { cacheReadInputTokens: 50, cachedTokens: 50 },
    })
    expect(normalizeCacheUsage({ prompt: null, completion: undefined, cacheReads: -3, cacheWrites: 0 })).toEqual({
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    })
  })
})

describe('toModerationRejection', () => {
  const rule = {
    pluginName: 'qtap-plugin-acme',
    providerName: 'Acme',
    codes: ['content_blocked', '451'],
    phrases: ['Safety System'],
    patterns: [/refus(ed|al) .* policy/],
    defaultReason: 'acme_refusal',
  }

  it('maps a refusal by string or numeric code, from code or error.code', () => {
    const byCode = toModerationRejection(Object.assign(new Error('blocked'), { code: 'content_blocked', status: 400 }), rule) as Error &
      Record<string, unknown>
    expect(byCode.name).toBe('ModerationRejectionError')
    expect(byCode).toMatchObject({ code: PLUGIN_ERROR_CODES.MODERATION_REJECTED, message: 'blocked', statusCode: 400, providerReason: 'content_blocked', pluginName: 'qtap-plugin-acme' })
    const nested = toModerationRejection({ message: 'no', error: { code: 451 } }, rule) as Record<string, unknown>
    expect(nested).toMatchObject({ providerReason: '451' })
  })

  it('maps a refusal by wording (case ignored) or pattern, with the default reason', () => {
    expect(toModerationRejection(new Error('Rejected by our safety system'), rule)).toMatchObject({ providerReason: 'acme_refusal' })
    expect(toModerationRejection(new Error('Request refused under the content policy'), rule)).toMatchObject({
      code: PLUGIN_ERROR_CODES.MODERATION_REJECTED,
    })
  })

  it('gives a refusal with no message the rule’s message, or a default', () => {
    expect((toModerationRejection({ code: 'content_blocked' }, rule) as Error).message).toBe('Acme refused this request on content grounds')
    expect((toModerationRejection({ code: 'content_blocked' }, { ...rule, message: 'Acme said no' }) as Error).message).toBe('Acme said no')
  })

  it('leaves every other error exactly as thrown', () => {
    const rateLimit = Object.assign(new Error('Rate limit reached'), { status: 429, code: 'rate_limit' })
    expect(toModerationRejection(rateLimit, rule)).toBe(rateLimit)
    expect(toModerationRejection('a string', rule)).toBe('a string')
    expect(toModerationRejection(null, rule)).toBeNull()
  })
})

describe('a tool call with no name', () => {
  class Probe extends OpenAICompatibleProvider {
    constructor() {
      super({ baseUrl: 'http://localhost:1/v1', providerName: 'Probe' })
    }
    normalize(calls: unknown[]) {
      return this.normalizeToolCalls(calls)
    }
    get log() {
      return this.logger
    }
  }

  it('is dropped, with a debug log', () => {
    const probe = new Probe()
    const debug = jest.spyOn(probe.log, 'debug')
    expect(
      probe.normalize([
        { id: 'a', function: { name: 'roll', arguments: { sides: 6 } } },
        { id: 'b', function: { arguments: '{}' } },
      ])
    ).toEqual([{ id: 'a', type: 'function', function: { name: 'roll', arguments: '{"sides":6}' } }])
    expect(debug).toHaveBeenCalledWith('Probe: dropped tool calls with no function name', expect.objectContaining({ dropped: 1 }))
  })
})
