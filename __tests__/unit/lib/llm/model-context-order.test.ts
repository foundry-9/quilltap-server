/**
 * One order for model facts (profile-kernel spec §5.11, Phase 12): the
 * profile, then the plugin's model table, the host's per-model tables, the
 * plugin's provider-wide `defaultContextWindow`, the host's per-provider
 * table, and a hard default of 8,192 — every table searched with
 * `findModelEntry` (no substring matching, `name` ≡ `name:latest`), and no
 * "8192 means the plugin declared nothing" sentinel. Auto-Configure's
 * `lookupModelFacts` reads the host's per-model tables after OpenRouter's
 * public catalogue and leaves provider-wide figures to its estimate.
 *
 * The first block pins the order over invented plugins; the second pins what
 * the bundled plugins' real model names resolve to, including every name
 * whose window this phase changed (the release-notes list).
 */

import {
  getModelContextLimit,
  lookupModelContextLimit,
  resolveContextWindow,
  findHostModelFacts,
  HARD_DEFAULT_CONTEXT_WINDOW,
} from '@/lib/llm/model-context-data'
import { lookupModelFacts, clearModelCatalogCache } from '@/lib/llm/model-catalog'
import { providerRegistry } from '@/lib/plugins/provider-registry'
import { findOpenRouterPublicModel } from '@/lib/llm/pricing-fetcher'
import { loadBundledProviderPlugins } from '../../../helpers/bundled-provider-plugins'

jest.mock('@/lib/llm/pricing-fetcher', () => ({
  findOpenRouterPublicModel: jest.fn(),
  getPricingCache: jest.fn(),
}))

function textPlugin(
  providerName: string,
  text: { models?: Array<{ id: string; contextWindow?: number }>; defaultContextWindow?: number },
) {
  return {
    metadata: { providerName, displayName: providerName },
    config: { requiresApiKey: false, requiresBaseUrl: false },
    text: {
      capabilities: {},
      ...(text.defaultContextWindow !== undefined ? { defaultContextWindow: text.defaultContextWindow } : {}),
      getModelInfo: () =>
        (text.models ?? []).map((m) => ({ maxOutputTokens: 4096, supportsThinking: false, ...m })),
    },
  } as any
}

beforeEach(() => {
  jest.mocked(findOpenRouterPublicModel).mockResolvedValue(null)
  clearModelCatalogCache()
})

describe('the order, over invented plugins', () => {
  beforeAll(async () => {
    await providerRegistry.initialize([
      // Ollama's name, so the host's per-provider table (8192) and the
      // override table's Ollama rows are in play.
      textPlugin('OLLAMA', {
        models: [
          { id: 'mistral', contextWindow: 16384 },
          { id: 'mistral:7b', contextWindow: 65536 },
          { id: 'dolphin-mixtral', contextWindow: 32768 },
        ],
        defaultContextWindow: 4096,
      }),
      // OpenAI's name: FALLBACK_PRICING lists gpt-4o (128,000) and o1 (200,000).
      textPlugin('OPENAI', { models: [{ id: 'gpt-4', contextWindow: 8192 }], defaultContextWindow: 99000 }),
      // Google's name, declaring exactly 8192: the old sentinel read that as
      // "declared nothing" and answered the host's 1,000,000.
      textPlugin('GOOGLE', { defaultContextWindow: 8192 }),
      // Grok's name, declaring no window: the host's per-provider table answers.
      textPlugin('GROK', {}),
      // A third-party provider the host has never heard of.
      textPlugin('ACME', { models: [{ id: 'acme-large', contextWindow: 500000 }] }),
    ])
  })

  afterAll(async () => {
    await providerRegistry.initialize([])
  })

  it('reads the plugin model table before the host override table', () => {
    // MODEL_CONTEXT_OVERRIDES says mistral:7b is 32,768; the plugin says 65,536.
    expect(lookupModelContextLimit('OLLAMA', 'mistral:7b')).toEqual({ contextWindow: 65536, source: 'plugin-table' })
  })

  it('matches no table by substring', () => {
    // `mixtral` is inside `dolphin-mixtral`, and `gpt-4` inside `gpt-4.1`:
    // neither is the same model any more.
    expect(lookupModelContextLimit('OLLAMA', 'mixtral')).toEqual({ contextWindow: 4096, source: 'plugin-default' })
    expect(lookupModelContextLimit('OPENAI', 'gpt-4.1')).toEqual({ contextWindow: 99000, source: 'plugin-default' })
    // FALLBACK_PRICING's `gpt-4o` is not a dated `gpt-4o-2024-08-06`, nor is `o1` `o1-preview`.
    expect(getModelContextLimit('OPENAI', 'gpt-4o-2024-08-06')).toBe(99000)
    expect(getModelContextLimit('OPENAI', 'o1-preview')).toBe(99000)
  })

  it('reads `name` and `name:latest` as one model, and nothing else as a tag', () => {
    expect(getModelContextLimit('OLLAMA', 'mistral:latest')).toBe(16384)
    expect(getModelContextLimit('OLLAMA', 'Mistral')).toBe(16384)
    // A different tag is a different model: the host's override for it, if any.
    expect(lookupModelContextLimit('OLLAMA', 'mixtral:8x7b')).toEqual({ contextWindow: 32768, source: 'host-table' })
  })

  it('reads the host per-model tables before the plugin-wide declaration', () => {
    expect(lookupModelContextLimit('OLLAMA', 'llama3.1:8b')).toEqual({ contextWindow: 131072, source: 'host-table' })
    expect(lookupModelContextLimit('OPENAI', 'gpt-4o')).toEqual({ contextWindow: 128000, source: 'host-table' })
    // An override keyed `vendor/model` answers to its bare model name once.
    expect(getModelContextLimit('ACME', 'claude-3-haiku')).toBe(200000)
  })

  it('takes a declared default of exactly 8192 as declared (no sentinel)', () => {
    expect(lookupModelContextLimit('GOOGLE', 'some-gemini')).toEqual({ contextWindow: 8192, source: 'plugin-default' })
  })

  it('falls to the host per-provider table, then the hard default', () => {
    expect(lookupModelContextLimit('GROK', 'grok-unknown')).toEqual({ contextWindow: 131072, source: 'host-default' })
    expect(lookupModelContextLimit('ACME', 'acme-small')).toEqual({
      contextWindow: HARD_DEFAULT_CONTEXT_WINDOW,
      source: 'default',
    })
    expect(getModelContextLimit('NOT_INSTALLED', 'anything')).toBe(8192)
    expect(getModelContextLimit('ACME', 'acme-large')).toBe(500000)
  })

  it('lets the profile win over every table', () => {
    expect(resolveContextWindow('OLLAMA', 'mistral:7b', { maxContext: 12000 })).toBe(12000)
    expect(resolveContextWindow('ACME', 'acme-large', { maxContext: 12000 })).toBe(12000)
    expect(resolveContextWindow('ACME', 'acme-large', { maxContext: null })).toBe(500000)
    expect(resolveContextWindow('ACME', 'acme-large', { maxContext: 0 })).toBe(500000)
  })

  it('caps an Ollama profile that states no window, and reads an explicit num_ctx first (#770)', () => {
    // The table knows mistral:7b as far larger; unasked, Ollama is loaded with 8,192.
    expect(resolveContextWindow('OLLAMA', 'mistral:7b', { maxContext: null })).toBe(8192)
    expect(resolveContextWindow('OLLAMA', 'mistral:7b', { maxContext: 0 })).toBe(8192)
    // What is sent is the window: an explicit num_ctx wins over Max Context.
    expect(resolveContextWindow('OLLAMA', 'mistral:7b', { maxContext: 65536, parameters: { num_ctx: 16384 } })).toBe(16384)
    expect(resolveContextWindow('OLLAMA', 'mistral:7b', { maxContext: 65536, parameters: { num_ctx: 0 } })).toBe(65536)
    // Only Ollama: another provider's num_ctx parameter means nothing.
    expect(resolveContextWindow('ACME', 'acme-large', { maxContext: null, parameters: { num_ctx: 16384 } })).toBe(500000)
  })

  it('gives Auto-Configure the host per-model tables after the plugin table, and no provider-wide figure', async () => {
    const fromHost = await lookupModelFacts({ provider: 'OLLAMA', modelName: 'llama3.1:8b', apiKey: '' })
    expect(fromHost.maxContext).toBe(131072)
    expect(fromHost.sources.maxContext?.kind).toBe('host-table')

    const fromPlugin = await lookupModelFacts({ provider: 'OLLAMA', modelName: 'mistral:7b', apiKey: '' })
    expect(fromPlugin.maxContext).toBe(65536)
    expect(fromPlugin.sources.maxContext?.kind).toBe('plugin-table')

    // FALLBACK_PRICING says o1 takes no tools.
    const o1 = await lookupModelFacts({ provider: 'OPENAI', modelName: 'o1', apiKey: '' })
    expect(o1.maxContext).toBe(200000)
    expect(o1.supportsTools).toBe(false)
    expect(o1.sources.supportsTools?.kind).toBe('host-table')

    // Nothing model-specific is known: the plugin's `defaultContextWindow` is not a fact about it.
    const unknown = await lookupModelFacts({ provider: 'OLLAMA', modelName: 'qwen3:8b', apiKey: '' })
    expect(unknown.maxContext).toBeUndefined()
  })

  it('reads the host per-model tables through findModelEntry', () => {
    expect(findHostModelFacts('OPENAI', 'GPT-4O')?.contextWindow).toBe(128000)
    expect(findHostModelFacts('OPENAI', 'gpt-4o-2024-08-06')).toBeNull()
    expect(findHostModelFacts('OLLAMA', 'llama3.2:3b')?.contextWindow).toBe(131072)
  })
})

describe('the bundled plugins', () => {
  const bundled = loadBundledProviderPlugins()

  beforeAll(async () => {
    await providerRegistry.initialize(bundled.providers)
  })

  afterAll(async () => {
    await providerRegistry.initialize([])
  })

  // Names whose window this phase changed, with the rule that moved each.
  it.each([
    // The plugin's own row for the model, where a substring of another row answered before.
    // The GLM-4.6V series and GLM-5V-Turbo carry Z.AI's published windows (#626).
    ['Z_AI', 'glm-4.6v', 131072],
    ['Z_AI', 'glm-4.6v-flashx', 131072],
    ['Z_AI', 'glm-4.6v-flash', 131072],
    ['Z_AI', 'glm-5v-turbo', 200000],
    ['Z_AI', 'glm-4.5v', 65536],
    ['GROK', 'grok-4-1-fast', 2097152],
    // FALLBACK_PRICING's own row, where `o1` answered for `o1-mini` before.
    ['OPENAI', 'o1-mini', 128000],
    // Not in any table: the provider-wide figure, where a substring answered before.
    ['OPENAI', 'gpt-4.1', 128000],
    ['OPENAI', 'gpt-4.1-mini', 128000],
    ['OPENAI', 'gpt-3.5-turbo-0125', 128000],
    ['OLLAMA', 'mixtral', 8192],
  ])('%s %s now resolves to %i', (provider, modelName, expected) => {
    expect(getModelContextLimit(provider, modelName)).toBe(expected)
  })

  // A sample of names that did not change, one per step of the order.
  it.each([
    ['ANTHROPIC', 'claude-sonnet-4-5-20250929', 200000],
    ['ANTHROPIC', 'claude-sonnet-4-5', 200000],
    ['OPENAI', 'gpt-4o', 128000],
    ['OPENAI', 'gpt-4', 8192],
    ['OPENAI', 'gpt-4o-mini', 128000],
    ['GOOGLE', 'gemini-2.5-pro', 1000000],
    ['GOOGLE', 'gemini-2.0-flash', 1000000],
    ['GROK', 'grok-4', 131072],
    ['OLLAMA', 'mistral', 8192],
    ['OLLAMA', 'mistral:latest', 8192],
    ['OLLAMA', 'llama3.2:3b', 131072],
    ['OLLAMA', 'qwen3:8b', 8192],
    ['OPENROUTER', 'anthropic/claude-3-opus', 200000],
    ['OPENROUTER', 'openai/gpt-4o', 128000],
    ['NANOGPT', 'moonshotai/kimi-k3', 262144],
    ['DEEPSEEK', 'deepseek-v4-pro', 1048576],
    ['OPENAI_COMPATIBLE', 'local-model', 8192],
    ['LLAMA_CPP', 'default', 8192],
    ['Z_AI', 'glm-4.6', 200000],
  ])('%s %s still resolves to %i', (provider, modelName, expected) => {
    expect(getModelContextLimit(provider, modelName)).toBe(expected)
  })
})
