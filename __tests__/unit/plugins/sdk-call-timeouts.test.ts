/**
 * Issue #484: every non-chat call a plugin makes through a provider SDK — key
 * checks, model lists and image generation — gives up at its kind's budget in
 * the SDK's call-budget table (15 s for key checks and model lists, 300 s for
 * an image; spec 2 §5.5), with no retries on top.
 *
 * Each SDK is replaced by a client that never answers and fails only the way
 * the real one does: after its `timeout` (the OpenAI and Anthropic SDKs
 * default to ten minutes) on each of `maxRetries + 1` attempts (two retries by
 * default). `@google/genai` has no default timeout and does not retry unless
 * asked. On fake timers the call must still be pending one millisecond before
 * the budget and settled at it. The `fetch`-based sites are in
 * `metadata-fetch-timeouts.test.ts`.
 */

import { callBudgetMs } from '@quilltap/plugin-sdk/runtime'
import { mockHangingSdkCall } from '../../helpers/hanging-sdk-call'
import { OpenAIProvider } from '@/plugins/dist/qtap-plugin-openai/provider'
import { OpenAIImageProvider } from '@/plugins/dist/qtap-plugin-openai/image-provider'
import { GrokProvider } from '@/plugins/dist/qtap-plugin-grok/provider'
import { GrokImageProvider } from '@/plugins/dist/qtap-plugin-grok/image-provider'
import { NanoGPTImageProvider } from '@/plugins/dist/qtap-plugin-nanogpt/image-provider'
import { ZAIImageProvider } from '@/plugins/dist/qtap-plugin-z-ai/image-provider'
import { AnthropicProvider } from '@/plugins/dist/qtap-plugin-anthropic/provider'
import { GoogleProvider } from '@/plugins/dist/qtap-plugin-google/provider'

jest.mock('openai', () => {
  const { mockHangingSdkCall } = jest.requireActual('../../helpers/hanging-sdk-call')
  class MockOpenAI {
    models: { list: () => unknown }
    images: { generate: () => unknown }
    constructor(options: { timeout?: number; maxRetries?: number } = {}) {
      const hang = () => mockHangingSdkCall(options.timeout ?? 600_000, (options.maxRetries ?? 2) + 1)
      this.models = { list: hang }
      this.images = { generate: hang }
    }
  }
  return { __esModule: true, default: MockOpenAI, OpenAI: MockOpenAI }
})

jest.mock('@anthropic-ai/sdk', () => {
  const { mockHangingSdkCall } = jest.requireActual('../../helpers/hanging-sdk-call')
  class MockAnthropic {
    models: { list: () => unknown }
    constructor(options: { timeout?: number; maxRetries?: number } = {}) {
      this.models = { list: () => mockHangingSdkCall(options.timeout ?? 600_000, (options.maxRetries ?? 2) + 1) }
    }
  }
  return { __esModule: true, default: MockAnthropic, Anthropic: MockAnthropic }
})

// `moduleNameMapper` points '@google/genai' at the manual mock, which the root
// cannot type-import (the SDK lives in the plugin's node_modules).
const MockGoogleGenAI = (jest.requireActual('@google/genai') as { GoogleGenAI: jest.Mock }).GoogleGenAI

beforeEach(() => {
  jest.useFakeTimers()
  MockGoogleGenAI.mockReset()
  MockGoogleGenAI.mockImplementation((options: { httpOptions?: { timeout?: number } } = {}) => ({
    models: { list: () => mockHangingSdkCall(options.httpOptions?.timeout ?? Infinity, 1) },
  }))
})

afterEach(() => {
  jest.useRealTimers()
})

/** Unsettled one millisecond before the budget, settled at it. */
async function settlesAtBudget(run: () => Promise<unknown>, budgetMs: number): Promise<void> {
  let settled = false
  const done = run().then(
    () => { settled = true },
    () => { settled = true },
  )
  await jest.advanceTimersByTimeAsync(budgetMs - 1)
  expect(settled).toBe(false)
  await jest.advanceTimersByTimeAsync(1)
  expect(settled).toBe(true)
  await done
}

const IMAGE = { prompt: 'a lighthouse at dusk' }

describe('key check', () => {
  it('OpenAI', () => settlesAtBudget(() => new OpenAIProvider().validateApiKey('k'), callBudgetMs('keyCheck')))
  it('OpenAI images', () => settlesAtBudget(() => new OpenAIImageProvider().validateApiKey('k'), callBudgetMs('keyCheck')))
  it('Grok', () => settlesAtBudget(() => new GrokProvider().validateApiKey('k'), callBudgetMs('keyCheck')))
  it('Grok images', () => settlesAtBudget(() => new GrokImageProvider().validateApiKey('k'), callBudgetMs('keyCheck')))
  it('Anthropic', () => settlesAtBudget(() => new AnthropicProvider().validateApiKey('k'), callBudgetMs('keyCheck')))
  it('Google', () => settlesAtBudget(() => new GoogleProvider().validateApiKey('k'), callBudgetMs('keyCheck')))
})

describe('model list', () => {
  it('OpenAI', () => settlesAtBudget(() => new OpenAIProvider().getAvailableModels('k'), callBudgetMs('modelList')))
  it('OpenAI images', () => settlesAtBudget(() => new OpenAIImageProvider().getAvailableModels('k'), callBudgetMs('modelList')))
  it('Grok', () => settlesAtBudget(() => new GrokProvider().getAvailableModels('k'), callBudgetMs('modelList')))
  it('Z.AI images', () => settlesAtBudget(() => new ZAIImageProvider().getAvailableModels('k'), callBudgetMs('modelList')))
  it('Anthropic', () => settlesAtBudget(() => new AnthropicProvider().getAvailableModels('k'), callBudgetMs('modelList')))
  it('Anthropic cheap model', () => settlesAtBudget(() => new AnthropicProvider().resolveCheapModel('k'), callBudgetMs('modelList')))
  it('Google', () => settlesAtBudget(() => new GoogleProvider().getAvailableModels('k'), callBudgetMs('modelList')))
})

describe('image', () => {
  it('OpenAI', () => settlesAtBudget(() => new OpenAIImageProvider().generateImage({ ...IMAGE, model: 'gpt-image-1' }, 'k'), callBudgetMs('image')))
  it('Grok', () => settlesAtBudget(() => new GrokImageProvider().generateImage(IMAGE, 'k'), callBudgetMs('image')))
  it('NanoGPT', () => settlesAtBudget(() => new NanoGPTImageProvider().generateImage(IMAGE, 'k'), callBudgetMs('image')))
  it('Z.AI', () => settlesAtBudget(() => new ZAIImageProvider().generateImage(IMAGE, 'k'), callBudgetMs('image')))
})
