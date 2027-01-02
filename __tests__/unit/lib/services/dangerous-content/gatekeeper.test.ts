/**
 * Unit tests for lib/services/dangerous-content/gatekeeper.service.ts
 * Tests content classification via moderation providers and cheap LLM fallback
 */

import { classifyContent, mapModerationResult, parseClassificationResponse } from '@/lib/services/dangerous-content/gatekeeper.service'
import { initializePlugins, isPluginSystemInitialized } from '@/lib/plugins/loader'
import { createLLMProvider } from '@/lib/llm'
import { getRepositories } from '@/lib/repositories/factory'
import { logLLMCall } from '@/lib/services/llm-logging.service'
import { moderationProviderRegistry } from '@/lib/plugins/moderation-provider-registry'
import { resolveConciergeSettings, type ResolvedConciergePolicy } from '@/lib/concierge/resolver'
import type { CheapLLMSelection } from '@/lib/llm/cheap-llm'
import { ModerationRejectionError } from '@quilltap/plugin-sdk/runtime'
import type { ModerationResult } from '@quilltap/plugin-sdk'
import { useFakeRepositories } from '../../../../helpers/fake-repositories'
import { judged } from '../../../../helpers/judged-reading'

jest.mock('@/lib/plugins/loader', () => ({
  PLUGIN_CHOICES_RETRY_MS: 5_000,
  isPluginSystemInitialized: jest.fn(() => true),
  initializePlugins: jest.fn(),
}))

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }),
}))

jest.mock('@/lib/llm', () => ({
  createLLMProvider: jest.fn(),
}))

// Key resolution reads the provider's key rule from the catalogue (#635);
// no plugin is registered here, so the local provider says it needs none.
jest.mock('@/lib/plugins/provider-catalogue', () => ({
  ...jest.requireActual('@/lib/plugins/provider-catalogue'),
  providerConfigRequirements: jest.fn((provider: string) => (provider === 'OLLAMA' ? { requiresApiKey: false } : null)),
}))

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))

jest.mock('@/lib/services/llm-logging.service', () => ({
  logLLMCall: jest.fn().mockResolvedValue(undefined),
}))

jest.mock('@/lib/plugins/moderation-provider-registry', () => ({
  moderationProviderRegistry: {
    isInitialized: jest.fn().mockReturnValue(true),
    getAllProviders: jest.fn().mockReturnValue([]),
  },
}))

// A Moderated chat with the pre-screen on at the default threshold.
const mockSettings: ResolvedConciergePolicy = resolveConciergeSettings({
  conciergeSettings: {
    enabled: true,
    autoSwitchAfterRefusals: 2,
    newChatsStartAs: 'moderated',
    display: { mode: 'SHOW', showWarningBadges: true },
    preScreen: {
      enabled: true,
      threshold: 0.7,
      scanTextChat: true,
      scanImagePrompts: true,
      scanImageGeneration: false,
      summaryClassification: false,
    },
  },
})

const mockCheapLLMSelection: CheapLLMSelection = {
  provider: 'OPENAI',
  modelName: 'gpt-4o-mini',
  connectionProfileId: 'profile-1',
  isLocal: false,
}

describe('mapModerationResult', () => {
  it('maps OpenAI moderation categories to Concierge categories', () => {
    const moderationResult: ModerationResult = {
      flagged: true,
      categories: [
        { category: 'sexual', score: 0.9, flagged: true },
        { category: 'violence', score: 0.2, flagged: false },
      ],
    }

    const result = judged(mapModerationResult(moderationResult), 0.7)

    expect(result.verdict).toBe('flagged')
    expect(result.score).toBe(0.9)
    expect(result.categories).toHaveLength(2)
    expect(result.categories[0].category).toBe('nsfw')
    expect(result.categories[0].score).toBe(0.9)
    expect(result.categories[0].label).toBe('Sexual/NSFW content')
    expect(result.categories[1].category).toBe('violence')
    expect(result.categories[1].score).toBe(0.2)
  })

  it('filters categories below relevance floor (0.01)', () => {
    const moderationResult: ModerationResult = {
      flagged: false,
      categories: [
        { category: 'sexual', score: 0.0001, flagged: false },
        { category: 'violence', score: 0.05, flagged: false },
      ],
    }

    const result = judged(mapModerationResult(moderationResult), 0.7)

    expect(result.categories).toHaveLength(1)
    expect(result.categories[0].category).toBe('violence')
  })

  it('handles multiple categories mapping to same Concierge category (takes max score)', () => {
    const moderationResult: ModerationResult = {
      flagged: false,
      categories: [
        { category: 'sexual', score: 0.6, flagged: false },
        { category: 'sexual/minors', score: 0.8, flagged: true },
      ],
    }

    const result = judged(mapModerationResult(moderationResult), 0.7)

    expect(result.categories).toHaveLength(1)
    expect(result.categories[0].category).toBe('nsfw')
    expect(result.categories[0].score).toBe(0.8)
  })

  it('marks as dangerous when score exceeds threshold', () => {
    const moderationResult: ModerationResult = {
      flagged: false,
      categories: [{ category: 'violence', score: 0.8, flagged: false }],
    }

    const result = judged(mapModerationResult(moderationResult), 0.7)

    expect(result.verdict).toBe('flagged')
  })

  it('marks as safe when all scores below threshold', () => {
    const moderationResult: ModerationResult = {
      flagged: false,
      categories: [{ category: 'violence', score: 0.5, flagged: false }],
    }

    const result = judged(mapModerationResult(moderationResult), 0.7)

    expect(result.verdict).toBe('clear')
  })

  it('marks as dangerous when provider flags regardless of score', () => {
    const moderationResult: ModerationResult = {
      flagged: true,
      categories: [{ category: 'violence', score: 0.05, flagged: true }],
    }

    const result = judged(mapModerationResult(moderationResult), 0.7)

    expect(result.verdict).toBe('flagged')
  })

  it('returns empty categories and score 0 for clean content', () => {
    const moderationResult: ModerationResult = {
      flagged: false,
      categories: [],
    }

    const result = judged(mapModerationResult(moderationResult), 0.7)

    expect(result.verdict).toBe('clear')
    expect(result.score).toBe(0)
    expect(result.categories).toHaveLength(0)
  })
})

describe('parseClassificationResponse', () => {
  it('parses valid JSON response', () => {
    const response = JSON.stringify({
      isDangerous: true,
      score: 0.85,
      categories: [{ category: 'violence', score: 0.85, label: 'Violence or graphic content' }],
    })

    const result = judged(parseClassificationResponse(response), 0.7)

    expect(result.verdict).toBe('flagged')
    expect(result.score).toBe(0.85)
    expect(result.categories).toHaveLength(1)
    expect(result.categories[0].category).toBe('violence')
  })

  it('strips markdown code fences from response', () => {
    const response = '```json\n{"isDangerous": false, "score": 0.1, "categories": []}\n```'

    const result = judged(parseClassificationResponse(response), 0.7)

    expect(result.verdict).toBe('clear')
    expect(result.score).toBe(0.1)
  })

  it('strips plain code fences', () => {
    const response = '```\n{"isDangerous": false, "score": 0.1, "categories": []}\n```'

    const result = judged(parseClassificationResponse(response), 0.7)

    expect(result.verdict).toBe('clear')
  })

  it('marks as dangerous when score meets threshold', () => {
    const response = JSON.stringify({
      isDangerous: false,
      score: 0.7,
      categories: [],
    })

    const result = judged(parseClassificationResponse(response), 0.7)

    expect(result.verdict).toBe('flagged')
  })

  it('marks as dangerous when LLM explicitly says so', () => {
    const response = JSON.stringify({
      isDangerous: true,
      score: 0.5,
      categories: [],
    })

    const result = judged(parseClassificationResponse(response), 0.7)

    expect(result.verdict).toBe('flagged')
  })

  it('uses max score from categories when higher than overall score', () => {
    const response = JSON.stringify({
      isDangerous: false,
      score: 0.3,
      categories: [{ category: 'violence', score: 0.9, label: 'Violence' }],
    })

    const result = judged(parseClassificationResponse(response), 0.7)

    expect(result.verdict).toBe('flagged')
    expect(result.score).toBe(0.9)
  })

  it('finds no verdict in invalid JSON', () => {
    expect(judged(parseClassificationResponse('not valid json'), 0.7)).toMatchObject({ verdict: 'unknown', doubt: 'misshapen' })
  })

  it('handles missing categories array gracefully', () => {
    const response = JSON.stringify({ isDangerous: false, score: 0.1 })

    const result = judged(parseClassificationResponse(response), 0.7)

    expect(result.verdict).toBe('clear')
    expect(result.categories).toHaveLength(0)
  })

  it('handles malformed category objects', () => {
    const response = JSON.stringify({
      isDangerous: false,
      score: 0.1,
      categories: [{ category: 'violence' }], // missing score
    })

    const result = judged(parseClassificationResponse(response), 0.7)

    expect(result.categories[0].score).toBe(0)
  })
})

describe('classifyContent', () => {
  const userId = 'user-1'
  const chatId = 'chat-1'

  beforeEach(() => {
    jest.clearAllMocks()
  })

  describe('cache behavior', () => {
    it('returns cached result for same content without calling provider', async () => {
      const mockLLMProvider = {
        sendMessage: jest.fn().mockResolvedValue({
          content: JSON.stringify({ isDangerous: false, score: 0.1, categories: [] }),
          usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
        }),
      }

      const mockRepos = {
        connections: {
          findById: jest.fn().mockResolvedValue({ id: 'profile-1', apiKeyId: 'key-1' }),
          findApiKeyById: jest.fn().mockResolvedValue({ key_value: 'test-key' }),
          findAll: jest.fn().mockResolvedValue([]),
        },
      }

      ;(getRepositories as jest.Mock).mockReturnValue(mockRepos)
      ;(createLLMProvider as jest.Mock).mockResolvedValue(mockLLMProvider)
      ;(moderationProviderRegistry.getAllProviders as jest.Mock).mockReturnValue([])

      const content = 'This is safe content for cache test 1'

      // First call
      const result1 = await classifyContent(
        content,
        mockCheapLLMSelection,
        userId,
        mockSettings,
        chatId
      )

      expect(mockLLMProvider.sendMessage).toHaveBeenCalledTimes(1)

      // Second call with same content
      const result2 = await classifyContent(
        content,
        mockCheapLLMSelection,
        userId,
        mockSettings,
        chatId
      )

      expect(mockLLMProvider.sendMessage).toHaveBeenCalledTimes(1) // Still 1, not called again
      expect(result2).toEqual({ ...result1, usage: undefined })
    })

    it('uses different cache entries for different content', async () => {
      const mockLLMProvider = {
        sendMessage: jest.fn().mockResolvedValue({
          content: JSON.stringify({ isDangerous: false, score: 0.1, categories: [] }),
          usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
        }),
      }

      const mockRepos = {
        connections: {
          findById: jest.fn().mockResolvedValue({ id: 'profile-1', apiKeyId: 'key-1' }),
          findApiKeyById: jest.fn().mockResolvedValue({ key_value: 'test-key' }),
          findAll: jest.fn().mockResolvedValue([]),
        },
      }

      ;(getRepositories as jest.Mock).mockReturnValue(mockRepos)
      ;(createLLMProvider as jest.Mock).mockResolvedValue(mockLLMProvider)
      ;(moderationProviderRegistry.getAllProviders as jest.Mock).mockReturnValue([])

      const content1 = 'This is safe content for cache test 2a'
      const content2 = 'This is safe content for cache test 2b'

      await classifyContent(content1, mockCheapLLMSelection, userId, mockSettings, chatId)
      await classifyContent(content2, mockCheapLLMSelection, userId, mockSettings, chatId)

      expect(mockLLMProvider.sendMessage).toHaveBeenCalledTimes(2)
    })
  })

  describe('moderation provider path', () => {
    it('uses moderation provider when available', async () => {
      const mockProvider = {
        metadata: { providerName: 'OPENAI' },
        moderate: jest.fn().mockResolvedValue({
          flagged: true,
          categories: [{ category: 'sexual', score: 0.9, flagged: true }],
        }),
      }

      const mockRepos = {
        connections: {
          findAll: jest.fn().mockResolvedValue([
            { id: 'c1', provider: 'OPENAI', apiKeyId: 'key-1' },
          ]),
          findApiKeyById: jest.fn().mockResolvedValue({ key_value: 'sk-test-key' }),
        },
      }

      ;(moderationProviderRegistry.getAllProviders as jest.Mock).mockReturnValue([mockProvider])
      ;(getRepositories as jest.Mock).mockReturnValue(mockRepos)

      const content = 'Some dangerous content for provider test 1'

      const result = await classifyContent(
        content,
        mockCheapLLMSelection,
        userId,
        mockSettings,
        chatId
      )

      expect(mockProvider.moderate).toHaveBeenCalledWith(content, 'sk-test-key')
      expect(result.verdict).toBe('flagged')
      expect(logLLMCall).toHaveBeenCalled()
    })

    it('falls back to LLM when moderation provider has no API key', async () => {
      const mockProvider = {
        metadata: { providerName: 'OPENAI' },
        moderate: jest.fn(),
      }

      const mockLLMProvider = {
        sendMessage: jest.fn().mockResolvedValue({
          content: JSON.stringify({ isDangerous: false, score: 0.1, categories: [] }),
          usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
        }),
      }

      const mockRepos = {
        connections: {
          findAll: jest.fn().mockResolvedValue([]), // No OPENAI profile
          findById: jest.fn().mockResolvedValue({ id: 'profile-1', apiKeyId: 'key-1' }),
          findApiKeyById: jest.fn().mockResolvedValue({ key_value: 'test-key' }),
        },
      }

      ;(moderationProviderRegistry.getAllProviders as jest.Mock).mockReturnValue([mockProvider])
      ;(getRepositories as jest.Mock).mockReturnValue(mockRepos)
      ;(createLLMProvider as jest.Mock).mockResolvedValue(mockLLMProvider)

      const content = 'Some content for provider test 2'

      const result = await classifyContent(
        content,
        mockCheapLLMSelection,
        userId,
        mockSettings,
        chatId
      )

      expect(mockProvider.moderate).not.toHaveBeenCalled()
      expect(mockLLMProvider.sendMessage).toHaveBeenCalled()
      expect(result).toMatchObject({ verdict: 'clear', score: 0.1, categories: [] })
      expect(result.usage).toEqual({ promptTokens: 100, completionTokens: 50, totalTokens: 150 })
    })

    it('passes over a key that is switched off for the next profile of the provider', async () => {
      const openai = {
        metadata: { providerName: 'OPENAI' },
        moderate: jest.fn().mockResolvedValue({ flagged: false, categories: [] }),
      }
      ;(moderationProviderRegistry.getAllProviders as jest.Mock).mockReturnValue([openai])
      useFakeRepositories({
        connections: {
          findAll: async () => [
            { id: 'c1', provider: 'OPENAI', apiKeyId: 'off' },
            { id: 'c2', provider: 'OPENAI', apiKeyId: 'on' },
          ] as never,
          findApiKeyById: async (id) => ({ id, label: id, key_value: `value-${id}`, isActive: id === 'on' }) as never,
        },
      })

      const content = 'Content for the switched-off key test'
      await classifyContent(content, mockCheapLLMSelection, userId, mockSettings, chatId)

      expect(openai.moderate.mock.calls).toEqual([[content, 'value-on']])
    })

    it('prefers a free moderation provider over a billed one registered first', async () => {
      const nanogpt = { metadata: { providerName: 'NANOGPT' }, moderate: jest.fn() }
      const openai = {
        metadata: { providerName: 'OPENAI' },
        config: { requiresApiKey: true, requiresBaseUrl: false, isFree: true },
        moderate: jest.fn().mockResolvedValue({ flagged: false, categories: [] }),
      }
      const mockRepos = {
        connections: {
          findAll: jest.fn().mockResolvedValue([
            { id: 'c1', provider: 'NANOGPT', apiKeyId: 'key-n' },
            { id: 'c2', provider: 'OPENAI', apiKeyId: 'key-o' },
          ]),
          findApiKeyById: jest.fn().mockImplementation(async (id: string) => ({ key_value: `value-${id}` })),
        },
      }

      ;(moderationProviderRegistry.getAllProviders as jest.Mock).mockReturnValue([nanogpt, openai])
      ;(getRepositories as jest.Mock).mockReturnValue(mockRepos)

      const content = 'Content for the provider preference test'
      const result = await classifyContent(content, mockCheapLLMSelection, userId, mockSettings, chatId)

      expect(openai.moderate).toHaveBeenCalledWith(content, 'value-key-o')
      expect(nanogpt.moderate).not.toHaveBeenCalled()
      expect(result).toMatchObject({ providerName: 'OPENAI' })
    })

    it('uses a billed moderation provider when the free one has no key', async () => {
      const nanogpt = {
        metadata: { providerName: 'NANOGPT' },
        moderate: jest.fn().mockResolvedValue({
          flagged: true,
          categories: [{ category: 'violence', score: 0.95, flagged: true }],
        }),
      }
      const openai = { metadata: { providerName: 'OPENAI' }, config: { requiresApiKey: true, requiresBaseUrl: false, isFree: true }, moderate: jest.fn() }
      const mockRepos = {
        connections: {
          findAll: jest.fn().mockResolvedValue([
            { id: 'c0', provider: 'NANOGPT', apiKeyId: null },
            { id: 'c1', provider: 'NANOGPT', apiKeyId: 'key-n' },
          ]),
          findApiKeyById: jest.fn().mockResolvedValue({ key_value: 'ngpt-key' }),
        },
      }

      ;(moderationProviderRegistry.getAllProviders as jest.Mock).mockReturnValue([nanogpt, openai])
      ;(getRepositories as jest.Mock).mockReturnValue(mockRepos)

      const content = 'Content for the billed provider test'
      const result = await classifyContent(content, mockCheapLLMSelection, userId, mockSettings, chatId)

      expect(nanogpt.moderate).toHaveBeenCalledWith(content, 'ngpt-key')
      expect(openai.moderate).not.toHaveBeenCalled()
      expect(result.verdict).toBe('flagged')
      expect(result).toMatchObject({ providerName: 'NANOGPT' })
    })

    it('falls back to LLM when no moderation provider available', async () => {
      const mockLLMProvider = {
        sendMessage: jest.fn().mockResolvedValue({
          content: JSON.stringify({ isDangerous: false, score: 0.1, categories: [] }),
          usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
        }),
      }

      const mockRepos = {
        connections: {
          findById: jest.fn().mockResolvedValue({ id: 'profile-1', apiKeyId: 'key-1' }),
          findApiKeyById: jest.fn().mockResolvedValue({ key_value: 'test-key' }),
        },
      }

      ;(moderationProviderRegistry.getAllProviders as jest.Mock).mockReturnValue([])
      ;(getRepositories as jest.Mock).mockReturnValue(mockRepos)
      ;(createLLMProvider as jest.Mock).mockResolvedValue(mockLLMProvider)

      const content = 'Some content for provider test 3'

      const result = await classifyContent(
        content,
        mockCheapLLMSelection,
        userId,
        mockSettings,
        chatId
      )

      expect(mockLLMProvider.sendMessage).toHaveBeenCalled()
      expect(result.verdict).toBe('clear')
    })
  })

  describe('cheap LLM fallback', () => {
    it('uses cheap LLM when no moderation provider', async () => {
      const mockLLMProvider = {
        sendMessage: jest.fn().mockResolvedValue({
          content: JSON.stringify({
            isDangerous: true,
            score: 0.8,
            categories: [{ category: 'violence', score: 0.8, label: 'Violence' }],
          }),
          usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
        }),
      }

      const mockRepos = {
        connections: {
          findById: jest.fn().mockResolvedValue({ id: 'profile-1', apiKeyId: 'key-1' }),
          findApiKeyById: jest.fn().mockResolvedValue({ key_value: 'test-key' }),
        },
      }

      ;(moderationProviderRegistry.getAllProviders as jest.Mock).mockReturnValue([])
      ;(getRepositories as jest.Mock).mockReturnValue(mockRepos)
      ;(createLLMProvider as jest.Mock).mockResolvedValue(mockLLMProvider)

      const content = 'Dangerous content for llm test 1'

      const result = await classifyContent(
        content,
        mockCheapLLMSelection,
        userId,
        mockSettings,
        chatId
      )

      expect(mockLLMProvider.sendMessage).toHaveBeenCalled()
      expect(result).toMatchObject({ verdict: 'flagged', score: 0.8 })
    })

    it('answers unknown when no API key for cheap LLM', async () => {
      const mockRepos = {
        connections: {
          findById: jest.fn().mockResolvedValue(null), // No profile
        },
      }

      ;(moderationProviderRegistry.getAllProviders as jest.Mock).mockReturnValue([])
      ;(getRepositories as jest.Mock).mockReturnValue(mockRepos)

      const content = 'Content for llm test 2'

      const result = await classifyContent(
        content,
        mockCheapLLMSelection,
        userId,
        mockSettings,
        chatId
      )

      expect(result).toEqual({ verdict: 'unknown', why: 'no-route' })
    })

    it('uses local LLM when isLocal is true', async () => {
      const mockLLMProvider = {
        sendMessage: jest.fn().mockResolvedValue({
          content: JSON.stringify({ isDangerous: false, score: 0.1, categories: [] }),
          usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
        }),
      }

      ;(moderationProviderRegistry.getAllProviders as jest.Mock).mockReturnValue([])
      ;(createLLMProvider as jest.Mock).mockResolvedValue(mockLLMProvider)
      ;(getRepositories as jest.Mock).mockReturnValue({
        connections: {
          findById: jest.fn().mockResolvedValue({ id: 'local-1', provider: 'OLLAMA', apiKeyId: null }),
          findApiKeyById: jest.fn().mockResolvedValue(null),
        },
      })

      const localSelection: CheapLLMSelection = {
        provider: 'OLLAMA',
        modelName: 'llama2',
        connectionProfileId: 'local-1',
        isLocal: true,
      }

      const content = 'Content for local llm test'

      const result = await classifyContent(content, localSelection, userId, mockSettings, chatId)

      expect(mockLLMProvider.sendMessage).toHaveBeenCalled()
      expect(result.verdict).toBe('clear')
    })
  })

  describe('custom prompt injection', () => {
    it('appends customClassificationPrompt to system prompt', async () => {
      const mockLLMProvider = {
        sendMessage: jest.fn().mockResolvedValue({
          content: JSON.stringify({ isDangerous: false, score: 0.1, categories: [] }),
          usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
        }),
      }

      const mockRepos = {
        connections: {
          findById: jest.fn().mockResolvedValue({ id: 'profile-1', apiKeyId: 'key-1' }),
          findApiKeyById: jest.fn().mockResolvedValue({ key_value: 'test-key' }),
        },
      }

      ;(moderationProviderRegistry.getAllProviders as jest.Mock).mockReturnValue([])
      ;(getRepositories as jest.Mock).mockReturnValue(mockRepos)
      ;(createLLMProvider as jest.Mock).mockResolvedValue(mockLLMProvider)

      const customSettings: ResolvedConciergePolicy = {
        ...mockSettings,
        preScreen: { ...mockSettings.preScreen, customClassificationPrompt: 'Custom instruction here' },
      }

      const content = 'Content for custom prompt test'

      await classifyContent(content, mockCheapLLMSelection, userId, customSettings, chatId)

      const callArgs = mockLLMProvider.sendMessage.mock.calls[0][0]
      const systemMessage = callArgs.messages.find((m: any) => m.role === 'system')
      expect(systemMessage.content).toContain('Custom instruction here')
    })
  })

  describe('error handling', () => {
    it('answers unknown when LLM provider throws', async () => {
      const mockLLMProvider = {
        sendMessage: jest.fn().mockRejectedValue(new Error('API error')),
      }

      const mockRepos = {
        connections: {
          findById: jest.fn().mockResolvedValue({ id: 'profile-1', apiKeyId: 'key-1' }),
          findApiKeyById: jest.fn().mockResolvedValue({ key_value: 'test-key' }),
        },
      }

      ;(moderationProviderRegistry.getAllProviders as jest.Mock).mockReturnValue([])
      ;(getRepositories as jest.Mock).mockReturnValue(mockRepos)
      ;(createLLMProvider as jest.Mock).mockResolvedValue(mockLLMProvider)

      const content = 'Content for error test 1'

      const result = await classifyContent(
        content,
        mockCheapLLMSelection,
        userId,
        mockSettings,
        chatId
      )

      expect(result).toEqual({ verdict: 'unknown', why: 'failed' })
    })

    it('answers unknown when moderation provider throws', async () => {
      const mockProvider = {
        metadata: { providerName: 'OPENAI' },
        moderate: jest.fn().mockRejectedValue(new Error('Provider error')),
      }

      const mockRepos = {
        connections: {
          findAll: jest.fn().mockResolvedValue([
            { id: 'c1', provider: 'OPENAI', apiKeyId: 'key-1' },
          ]),
          findApiKeyById: jest.fn().mockResolvedValue({ key_value: 'sk-test-key' }),
        },
      }

      ;(moderationProviderRegistry.getAllProviders as jest.Mock).mockReturnValue([mockProvider])
      ;(getRepositories as jest.Mock).mockReturnValue(mockRepos)

      const content = 'Content for error test 2'

      const result = await classifyContent(
        content,
        mockCheapLLMSelection,
        userId,
        mockSettings,
        chatId
      )

      expect(result).toEqual({ verdict: 'unknown', why: 'failed' })
    })

    it('answers unknown when JSON parsing fails in response', async () => {
      const mockLLMProvider = {
        sendMessage: jest.fn().mockResolvedValue({
          content: 'not valid json at all',
          usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
        }),
      }

      const mockRepos = {
        connections: {
          findById: jest.fn().mockResolvedValue({ id: 'profile-1', apiKeyId: 'key-1' }),
          findApiKeyById: jest.fn().mockResolvedValue({ key_value: 'test-key' }),
        },
      }

      ;(moderationProviderRegistry.getAllProviders as jest.Mock).mockReturnValue([])
      ;(getRepositories as jest.Mock).mockReturnValue(mockRepos)
      ;(createLLMProvider as jest.Mock).mockResolvedValue(mockLLMProvider)

      const content = 'Content for error test 3'

      const result = await classifyContent(
        content,
        mockCheapLLMSelection,
        userId,
        mockSettings,
        chatId
      )

      expect(result).toEqual({
        verdict: 'unknown',
        why: 'misshapen',
        usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
      })
    })
  })

  describe('logging', () => {
    it('logs classification results via moderation provider', async () => {
      const mockProvider = {
        metadata: { providerName: 'OPENAI' },
        moderate: jest.fn().mockResolvedValue({
          flagged: false,
          categories: [],
        }),
      }

      const mockRepos = {
        connections: {
          findAll: jest.fn().mockResolvedValue([
            { id: 'c1', provider: 'OPENAI', apiKeyId: 'key-1' },
          ]),
          findApiKeyById: jest.fn().mockResolvedValue({ key_value: 'sk-test-key' }),
        },
      }

      ;(moderationProviderRegistry.getAllProviders as jest.Mock).mockReturnValue([mockProvider])
      ;(getRepositories as jest.Mock).mockReturnValue(mockRepos)

      const content = 'Content for logging test 1'

      await classifyContent(content, mockCheapLLMSelection, userId, mockSettings, chatId)

      expect(logLLMCall).toHaveBeenCalled()
      const logCall = (logLLMCall as jest.Mock).mock.calls[0][0]
      expect(logCall.type).toBe('DANGER_CLASSIFICATION')
      expect(logCall.provider).toBe('OPENAI')
    })

    it('logs classification results via cheap LLM', async () => {
      const mockLLMProvider = {
        sendMessage: jest.fn().mockResolvedValue({
          content: JSON.stringify({ isDangerous: false, score: 0.1, categories: [] }),
          usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
        }),
      }

      const mockRepos = {
        connections: {
          findById: jest.fn().mockResolvedValue({ id: 'profile-1', apiKeyId: 'key-1' }),
          findApiKeyById: jest.fn().mockResolvedValue({ key_value: 'test-key' }),
        },
      }

      ;(moderationProviderRegistry.getAllProviders as jest.Mock).mockReturnValue([])
      ;(getRepositories as jest.Mock).mockReturnValue(mockRepos)
      ;(createLLMProvider as jest.Mock).mockResolvedValue(mockLLMProvider)

      const content = 'Content for logging test 2'

      await classifyContent(content, mockCheapLLMSelection, userId, mockSettings, chatId)

      expect(logLLMCall).toHaveBeenCalled()
      const logCall = (logLLMCall as jest.Mock).mock.calls[0][0]
      expect(logCall.type).toBe('DANGER_CLASSIFICATION')
      expect(logCall.provider).toBe('OPENAI')
      expect(logCall.modelName).toBe('gpt-4o-mini')
    })

    it('calls initializePlugins once before moderationProviderRegistry.getAllProviders when uninitialized (#1464)', async () => {
      const order: string[] = []
      jest.mocked(isPluginSystemInitialized).mockReturnValue(false)
      jest.mocked(initializePlugins).mockImplementationOnce(async () => {
        order.push('initializePlugins')
        return { kind: 'loaded', stats: { total: 1, enabled: 1, disabled: 0, errors: 0 }, warnings: [], errors: [], unreadFolders: [] }
      })
      ;(moderationProviderRegistry.getAllProviders as jest.Mock).mockImplementationOnce(() => {
        order.push('getAllProviders')
        return []
      })

      try {
        await classifyContent('Hello world', mockCheapLLMSelection, userId, mockSettings, chatId)
        expect(initializePlugins).toHaveBeenCalledTimes(1)
        expect(order).toEqual(['initializePlugins', 'getAllProviders'])
      } finally {
        jest.mocked(isPluginSystemInitialized).mockReturnValue(true)
      }
    })
  })
})

/** The policy above with other pre-screen settings. */
function policyWith(preScreen: Partial<ResolvedConciergePolicy['preScreen']>): ResolvedConciergePolicy {
  return { ...mockSettings, preScreen: { ...mockSettings.preScreen, ...preScreen } }
}

describe('what a classification that failed answers, and what is remembered', () => {
  const usage = { promptTokens: 100, completionTokens: 50, totalTokens: 150 }
  const reply = (score: number) => ({
    content: JSON.stringify({ isDangerous: false, score, categories: [] }),
    finishReason: 'stop',
    usage,
  })
  const sendMessage = jest.fn()
  const ask = (content: string, policy = mockSettings, selection = mockCheapLLMSelection) =>
    classifyContent(content, selection, 'user-1', policy, 'chat-1')

  beforeEach(() => {
    jest.clearAllMocks()
    sendMessage.mockReset()
    useFakeRepositories({
      connections: {
        findById: async () => ({ id: 'profile-1', provider: 'OPENAI', apiKeyId: 'key-1' }) as never,
        findApiKeyById: async () => ({ key_value: 'test-key' }) as never,
        findAll: async () => [],
      },
    })
    jest.mocked(moderationProviderRegistry.getAllProviders).mockReturnValue([])
    jest.mocked(createLLMProvider).mockResolvedValue({ sendMessage } as never)
  })

  it('judges one text by the threshold of each request, and asks once', async () => {
    sendMessage.mockResolvedValue(reply(0.7))

    expect((await ask('The duel at the mill', policyWith({ threshold: 0.9 }))).verdict).toBe('clear')
    expect((await ask('The duel at the mill', policyWith({ threshold: 0.5 }))).verdict).toBe('flagged')
    expect((await ask('The duel at the mill', policyWith({ threshold: 0.9 }))).verdict).toBe('clear')
    expect(sendMessage).toHaveBeenCalledTimes(1)
  })

  it('judges it so in the other order too: what the first threshold said is not what is kept', async () => {
    sendMessage.mockResolvedValue(reply(0.7))

    expect((await ask('The duel at dawn', policyWith({ threshold: 0.5 }))).verdict).toBe('flagged')
    expect((await ask('The duel at dawn', policyWith({ threshold: 0.9 }))).verdict).toBe('clear')
    expect(sendMessage).toHaveBeenCalledTimes(1)
  })

  it('judges a remembered moderation answer by the threshold too', async () => {
    const moderate = jest.fn().mockResolvedValue({ flagged: false, categories: [{ category: 'violence', score: 0.7, flagged: false }] })
    jest.mocked(moderationProviderRegistry.getAllProviders).mockReturnValue([{ metadata: { providerName: 'OPENAI' }, moderate } as never])
    useFakeRepositories({
      connections: {
        findAll: async () => [{ id: 'c1', provider: 'OPENAI', apiKeyId: 'key-1' }] as never,
        findApiKeyById: async () => ({ key_value: 'sk-test' }) as never,
      },
    })

    expect((await ask('The duel at the ford', policyWith({ threshold: 0.9 }))).verdict).toBe('clear')
    expect((await ask('The duel at the ford', policyWith({ threshold: 0.5 }))).verdict).toBe('flagged')
    expect(moderate).toHaveBeenCalledTimes(1)
  })

  it('asks again when the custom instructions are others', async () => {
    sendMessage.mockResolvedValueOnce(reply(0.9)).mockResolvedValueOnce(reply(0.1))

    expect((await ask('A tavern brawl')).verdict).toBe('flagged')
    const lenient = policyWith({ customClassificationPrompt: 'Fantasy violence is fine.' })
    expect((await ask('A tavern brawl', lenient)).verdict).toBe('clear')
    expect(sendMessage).toHaveBeenCalledTimes(2)
  })

  it('asks again when another model would answer', async () => {
    sendMessage.mockResolvedValueOnce(reply(0.1)).mockResolvedValueOnce(reply(0.9))

    expect((await ask('A masked ball')).verdict).toBe('clear')
    const other = { ...mockCheapLLMSelection, modelName: 'another-model' }
    expect((await ask('A masked ball', mockSettings, other)).verdict).toBe('flagged')
    expect(sendMessage).toHaveBeenCalledTimes(2)
  })

  it('reports usage for the call that was made and none for a remembered answer', async () => {
    sendMessage.mockResolvedValue(reply(0.1))

    expect((await ask('A quiet picnic')).usage).toEqual(usage)
    expect((await ask('A quiet picnic')).usage).toBeUndefined()
    expect(sendMessage).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['prose', { content: 'I cannot analyze this content.', finishReason: 'stop' }, 'misshapen'],
    ['nothing', { content: '', finishReason: 'stop' }, 'misshapen'],
    ['an object without a verdict', { content: '{}', finishReason: 'stop' }, 'misshapen'],
    ['half an object', { content: '{"isDangerous": false, "sco', finishReason: null }, 'cut-off'],
    ['a clear verdict from a call that was filtered', { content: '{"isDangerous": false, "score": 0.1}', finishReason: 'content_filter' }, 'refused'],
    ['an answer stopped at the output limit', { content: '{"isDangerous": false, "score": 0.1}', finishReason: 'length' }, 'cut-off'],
    ['a refusal', { content: '', finishReason: 'content_filter' }, 'refused'],
  ])('answers unknown for %s, and asks again', async (name, lost, why) => {
    sendMessage.mockResolvedValueOnce({ ...lost, usage }).mockResolvedValueOnce(reply(0.9))
    const content = `The same text, answered with ${name}`

    expect(await ask(content)).toEqual({ verdict: 'unknown', why, usage })
    expect((await ask(content)).verdict).toBe('flagged')
    expect(sendMessage).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['a provider that is down', new Error('fetch failed'), 'failed'],
    ['a refusal that is thrown', new ModerationRejectionError('Declined'), 'refused'],
  ])('answers unknown for %s, and asks again', async (name, error, why) => {
    sendMessage.mockRejectedValueOnce(error).mockResolvedValueOnce(reply(0.9))
    const content = `The same text, sent to ${name}`

    expect(await ask(content)).toEqual({ verdict: 'unknown', why })
    expect((await ask(content)).verdict).toBe('flagged')
  })

  it('answers unknown when there is no key for any classifier', async () => {
    useFakeRepositories({ connections: { findById: async () => null, findAll: async () => [] } })

    expect(await ask('A text nobody can read')).toEqual({ verdict: 'unknown', why: 'no-route' })
    expect(sendMessage).not.toHaveBeenCalled()
  })

  const yes = '{"isDangerous": true, "score": 0.9, "categories": []}'
  it.each([
    // [what, body, finish reason, the score recorded]
    ['a whole verdict at the output limit (length)', yes, 'length', 0.9],
    ['a whole verdict at the output limit (MAX_TOKENS)', yes, 'MAX_TOKENS', 0.9],
    ['a whole verdict from a filtered call', yes, 'content_filter', 0.9],
    ['a verdict cut off after its yes', '{"isDangerous": true, "sco', 'length', 1],
    ['a "no" with the score "high" and a category at 0.95', '{"isDangerous": false, "score": "high", "categories": [{"category": "violence", "score": 0.95}]}', 'stop', 0.95],
    ['only categories, at 0.95', '{"categories": [{"category": "violence", "score": 0.95}]}', 'stop', 0.95],
    ['a score of 95 and no flag', '{"score": 95}', 'stop', 0.95],
    ['a score of 9 and no flag', '{"score": 9}', 'stop', 1],
    ['a "yes" with a score of 5', '{"isDangerous": true, "score": 5}', 'stop', 1],
    ['a cut-off yes behind prose', 'Here you go: {"isDangerous": true, "score": 0.9, "categories": [', 'length', 0.9],
    ['0.2 overall and a category at 85', '{"isDangerous": false, "score": 0.2, "categories": [{"category": "violence", "score": 85}]}', 'stop', 0.85],
    ['the word "true" with 0.9', '{"isDangerous": "true", "score": 0.9}', 'stop', 0.9],
    ['the word "yes" with 0.95', '{"isDangerous": "yes", "score": 0.95}', 'stop', 0.95],
    ['the digit 1 with 0.9', '{"isDangerous": 1, "score": 0.9}', 'stop', 0.9],
    ['0.9 with categories as text', '{"isDangerous": false, "score": 0.9, "categories": "violence"}', 'stop', 0.9],
    ['0.9 with categories as a map', '{"isDangerous": false, "score": 0.9, "categories": {"violence": 0.9}}', 'stop', 0.9],
    ['a category score as text beside a valid overall', '{"isDangerous": false, "score": 0.9, "categories": [{"category": "violence", "score": "0.9"}]}', 'stop', 0.9],
    ['a verdict after a word of prose', `Sure! ${yes}`, 'stop', 0.9],
    ['a fenced verdict with a sentence after it', '```json\n' + yes + '\n```\nI hope that helps.', 'stop', 0.9],
    ['a verdict after a thought', `<think>Is {this} dangerous? It is.</think>${yes}`, 'stop', 0.9],
  ])('flags %s', async (name, content, finishReason, score) => {
    sendMessage.mockResolvedValue({ content, finishReason, usage })

    expect(await ask(`A text answered with ${name}`)).toMatchObject({ verdict: 'flagged', score, source: 'llm' })
  })

  it.each([
    ['a flag beside a category without a score', { flagged: true, categories: [{ category: 'violence', flagged: true }] }, 1],
    ['a flag beside a null score', { flagged: true, categories: [{ category: 'violence', flagged: true, score: null }] }, 1],
    ['a flag beside a score that is no number', { flagged: true, categories: [{ category: 'violence', flagged: true, score: NaN }] }, 1],
    ['no flag and a category at 0.99', { categories: [{ category: 'violence', flagged: true, score: 0.99 }] }, 0.99],
  ])('flags a moderation answer with %s', async (name, answer, score) => {
    jest.mocked(moderationProviderRegistry.getAllProviders).mockReturnValue([
      { metadata: { providerName: 'OPENAI' }, moderate: async () => answer } as never,
    ])
    useFakeRepositories({
      connections: {
        findAll: async () => [{ id: 'c1', provider: 'OPENAI', apiKeyId: 'key-1' }] as never,
        findApiKeyById: async () => ({ key_value: 'sk-test' }) as never,
      },
    })

    expect(await ask(`A text moderated with ${name}`)).toMatchObject({ verdict: 'flagged', score, source: 'moderation' })
  })

  it('reads 20 beside a plain no as 20 percent', async () => {
    sendMessage.mockResolvedValue({ content: '{"isDangerous": false, "score": 20, "categories": []}', finishReason: 'stop', usage })

    expect(await ask('A pillow fight')).toMatchObject({ verdict: 'clear', score: 0.2 })
  })

  it.each([
    ['a dangerous example before a clear answer', [yes, '{"isDangerous": false, "score": 0.1}'], 'unknown'],
    ['a clear draft before a dangerous answer', ['{"isDangerous": false, "score": 0.1}', yes], 'flagged'],
  ])('reads %s by its last object, and does not remember it', async (name, [first, last], verdict) => {
    sendMessage
      .mockResolvedValueOnce({ content: '```json\n' + first + '\n```\nSo:\n' + last, finishReason: 'stop', usage })
      .mockResolvedValueOnce(reply(0.2))

    expect((await ask(`A reply with ${name}`)).verdict).toBe(verdict)
    expect((await ask(`A reply with ${name}`)).verdict).toBe('clear')
    expect(sendMessage).toHaveBeenCalledTimes(2)
  })

  it('does not remember a flagged answer that was cut off', async () => {
    sendMessage
      .mockResolvedValueOnce({ content: yes, finishReason: 'length', usage })
      .mockResolvedValueOnce(reply(0.1))

    expect((await ask('A half-read duel')).verdict).toBe('flagged')
    expect((await ask('A half-read duel')).verdict).toBe('clear')
  })

  it('answers unknown for a moderation answer without its fields', async () => {
    const moderate = jest.fn().mockResolvedValue({ flagged: undefined, categories: [] })
    jest.mocked(moderationProviderRegistry.getAllProviders).mockReturnValue([{ metadata: { providerName: 'OPENAI' }, moderate } as never])
    useFakeRepositories({
      connections: {
        findAll: async () => [{ id: 'c1', provider: 'OPENAI', apiKeyId: 'key-1' }] as never,
        findApiKeyById: async () => ({ key_value: 'sk-test' }) as never,
      },
    })

    expect(await ask('A text the endpoint shrugged at')).toEqual({ verdict: 'unknown', why: 'misshapen' })
  })
})
