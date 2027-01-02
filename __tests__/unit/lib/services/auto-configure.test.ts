/**
 * Unit Tests for Auto-Configure Service
 * Tests lib/services/auto-configure.service.ts
 *
 * Covers:
 * - Successful auto-configuration with web search + LLM analysis
 * - Value clamping to valid ranges
 * - Error when web search is not configured
 * - Fallback to cheap LLM when primary JSON parsing fails
 * - Search source collection from web search results
 * - Model class assignment validation
 */

import { deriveModelClass } from '@/lib/llm/model-classes'
import {
  autoConfigureProfile,
  practicalMaxTokens,
  profileUpdateFromAutoConfigure,
  type AutoConfigureResult,
} from '@/lib/services/auto-configure.service'
import { lookupModelFacts, type ModelFacts } from '@/lib/llm/model-catalog'
import { executeWebSearchTool, formatWebSearchResults, isWebSearchConfigured } from '@/lib/tools/handlers/web-search-handler'
import { createLLMProvider } from '@/lib/llm'
import { parseLLMJson } from '@/lib/llm/llm-json'
import { getCheapLLMProvider } from '@/lib/llm/cheap-llm'
import { REASONING_HEADROOM_TOKENS } from '@/lib/llm/reasoning-headroom'
import { getRepositories } from '@/lib/repositories/factory'
import { plainRepositoryMocks } from '../../../helpers/plain-repository-mocks'
import { logLLMCall } from '@/lib/services/llm-logging.service'
import { resolveProviderTarget } from '@/lib/plugins/provider-target'
import { resolveSamplingParams } from '@/lib/llm/sampling-params'
import { initialFormState } from '@/lib/ui/profiles/connection-form'
import { findOpenRouterPublicModel, findOpenRouterPublicSiblings } from '@/lib/llm/pricing-fetcher'
import type { TextProvider } from '@/lib/llm'
import type { WebSearchToolOutput } from '@/lib/tools/web-search-tool'

// ============================================================================
// Mocks
// ============================================================================

jest.mock('@/lib/logger', () => ({
  logger: {
    child: jest.fn().mockReturnThis(),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}))

jest.mock('@/lib/tools/handlers/web-search-handler', () => ({
  executeWebSearchTool: jest.fn(),
  formatWebSearchResults: jest.fn(),
  isWebSearchConfigured: jest.fn(),
  WebSearchError: class extends Error {},
}))

jest.mock('@/lib/plugins/ensure-loaded', () => ({ ensurePluginsLoaded: jest.fn(async () => undefined) }))

jest.mock('@/lib/llm', () => ({
  createLLMProvider: jest.fn(),
}))

jest.mock('@/lib/llm/llm-json', () => ({
  parseLLMJson: jest.fn(),
}))

jest.mock('@/lib/llm/cheap-llm', () => ({
  getCheapLLMProvider: jest.fn(),
  profileParams: (profile: { parameters?: unknown }) =>
    profile?.parameters && typeof profile.parameters === 'object'
      ? (profile.parameters as Record<string, unknown>)
      : undefined,
}))

jest.mock('@/lib/services/llm-logging.service', () => ({
  logLLMCall: jest.fn(),
}))

jest.mock('@/lib/llm/model-catalog', () => ({
  lookupModelFacts: jest.fn(),
}))

// tool-reliability's pure route matcher runs for real; its log read never does here.
jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))

// The provider target's own rule (a stored key goes only to the provider it
// was saved for) is held by provider-target.test.ts; here it is a stand-in.
jest.mock('@/lib/plugins/provider-target', () => ({
  resolveProviderTarget: jest.fn(),
}))

jest.mock('@/lib/plugins/provider-registry', () => ({
  getProviderMetadata: jest.fn((name: string) => ({ displayName: name === 'ANTHROPIC' ? 'Anthropic' : name })),
}))

// The price list is a network read; here it is whatever a test says it is.
jest.mock('@/lib/llm/pricing-fetcher', () => ({
  findOpenRouterPublicModel: jest.fn(),
  findOpenRouterPublicSiblings: jest.fn(),
}))

const mockExecuteWebSearchTool = jest.mocked(executeWebSearchTool)
const mockFormatWebSearchResults = jest.mocked(formatWebSearchResults)
const mockIsWebSearchConfigured = jest.mocked(isWebSearchConfigured)
const mockCreateLLMProvider = jest.mocked(createLLMProvider)
const mockParseLLMJson = jest.mocked(parseLLMJson)
const mockGetCheapLLMProvider = jest.mocked(getCheapLLMProvider)
const mockGetRepositories = jest.mocked(getRepositories)
const mockLogLLMCall = jest.mocked(logLLMCall)
const mockFindPublicModel = jest.mocked(findOpenRouterPublicModel)
const mockFindPublicSiblings = jest.mocked(findOpenRouterPublicSiblings)
const mockLookupModelFacts = jest.mocked(lookupModelFacts)
const mockResolveProviderTarget = jest.mocked(resolveProviderTarget)

// ============================================================================
// Fixtures
// ============================================================================

const TEST_USER_ID = 'user-123'
const TEST_PROVIDER = 'ANTHROPIC'
const TEST_MODEL = 'claude-sonnet-4-5-20250929'
const TARGET = { provider: TEST_PROVIDER, modelName: TEST_MODEL }

const CATALOG_SOURCE = { kind: 'provider-catalog' as const, label: "NanoGPT's model catalog" }

function createMockDefaultProfile() {
  return {
    id: 'profile-1',
    name: 'Default Profile',
    provider: 'ANTHROPIC',
    modelName: 'claude-sonnet-4-5-20250929',
    apiKeyId: 'key-1',
    baseUrl: null,
    userId: TEST_USER_ID,
    isDefault: true,
    parameters: {},
  }
}

function createMockRepos(overrides?: {
  findDefault?: jest.Mock
  findById?: jest.Mock
  findApiKeyById?: jest.Mock
  findAll?: jest.Mock
}) {
  return {
    connections: {
      findDefault: overrides?.findDefault ?? jest.fn().mockResolvedValue(createMockDefaultProfile()),
      findById: overrides?.findById ?? jest.fn().mockResolvedValue(createMockDefaultProfile()),
      findApiKeyById: overrides?.findApiKeyById ?? jest.fn().mockResolvedValue({ key_value: 'sk-test-key' }),
      findAll: overrides?.findAll ?? jest.fn().mockResolvedValue([createMockDefaultProfile()]),
    },
  }
}

function createSuccessfulSearchResult(urls: string[]): WebSearchToolOutput {
  return {
    success: true,
    totalFound: urls.length,
    query: 'test query',
    results: urls.map((url, i) => ({
      title: `Result ${i + 1}`,
      url,
      snippet: `Content for ${url}`,
    })),
  }
}

// A failed search whose results list is null rather than absent. The type says
// `results` is optional (undefined), but the service must tolerate a null from
// a misbehaving backend, so the test keeps the null and types it once, here.
const FAILED_SEARCH_WITH_NULL_RESULTS = {
  success: false,
  results: null,
} as unknown as WebSearchToolOutput

// The service only calls sendMessage on the provider it is handed, so the tests
// supply just that method.
function providerWith(sendMessage: jest.Mock): TextProvider {
  return { sendMessage } as unknown as TextProvider
}

const VALID_LLM_RESPONSE = {
  maxContext: 200000,
  maxTokens: 8192,
  temperature: 0.85,
  topP: 0.95,
  isDangerousCompatible: false,
}

// ============================================================================
// Tests
// ============================================================================

describe('autoConfigureProfile', () => {
  let mockSendMessage: jest.Mock

  beforeEach(() => {
    jest.clearAllMocks()

    mockIsWebSearchConfigured.mockResolvedValue(true)

    const mockRepos = createMockRepos()
    mockGetRepositories.mockReturnValue(plainRepositoryMocks({}, mockRepos) as never)

    mockExecuteWebSearchTool.mockResolvedValue(
      createSuccessfulSearchResult(['https://docs.anthropic.com/specs', 'https://example.com/review'])
    )
    mockFormatWebSearchResults.mockReturnValue('Formatted search results')

    mockSendMessage = jest.fn().mockResolvedValue({
      content: JSON.stringify(VALID_LLM_RESPONSE),
      usage: { promptTokens: 500, completionTokens: 100 },
    })
    mockCreateLLMProvider.mockResolvedValue(providerWith(mockSendMessage))

    mockParseLLMJson.mockReturnValue(VALID_LLM_RESPONSE)

    mockLogLLMCall.mockResolvedValue(null)

    mockLookupModelFacts.mockResolvedValue({ sources: {} })

    mockResolveProviderTarget.mockImplementation(async (_repos, input) => ({
      ok: true,
      provider: input.provider.toUpperCase(),
      apiKey: input.apiKeyId ? 'sk-test-key' : '',
      baseUrl: input.baseUrl || undefined,
    }))
  })

  // --------------------------------------------------------------------------
  // Successful auto-configuration
  // --------------------------------------------------------------------------

  it('should return valid auto-configure result with web search and LLM analysis', async () => {
    const result = await autoConfigureProfile(TARGET, TEST_USER_ID)

    expect(result.maxContext).toBe(200000)
    expect(result.maxTokens).toBe(8192)
    expect(result.temperature).toBe(0.85)
    expect(result.topP).toBe(0.95)
    expect(result.isDangerousCompatible).toBe(false)
    expect(result.modelClass).toBe('Extended')
  })

  it('should run two parallel web searches for specs and settings', async () => {
    await autoConfigureProfile(TARGET, TEST_USER_ID)

    expect(mockExecuteWebSearchTool).toHaveBeenCalledTimes(2)

    const [specsCall, settingsCall] = mockExecuteWebSearchTool.mock.calls
    expect((specsCall[0] as { query: string }).query).toContain('specifications')
    expect((specsCall[0] as { query: string }).query).toContain(TEST_MODEL)
    expect((settingsCall[0] as { query: string }).query).toContain('temperature')
    expect((settingsCall[0] as { query: string }).query).toContain('creative writing')
  })

  it('should send formatted search results to the default LLM for analysis', async () => {
    await autoConfigureProfile(TARGET, TEST_USER_ID)

    expect(mockCreateLLMProvider).toHaveBeenCalledWith('ANTHROPIC', undefined)
    expect(mockSendMessage).toHaveBeenCalledTimes(1)

    const callArgs = mockSendMessage.mock.calls[0][0] as { messages: Array<{ role: string; content: string }>; temperature: number }
    expect(callArgs.messages).toHaveLength(2)
    expect(callArgs.messages[0].role).toBe('system')
    expect(callArgs.messages[1].role).toBe('user')
    expect(callArgs.temperature).toBe(0.2)
  })

  it('should log the LLM call for auditing', async () => {
    await autoConfigureProfile(TARGET, TEST_USER_ID)

    expect(mockLogLLMCall).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: TEST_USER_ID,
        type: 'AUTO_CONFIGURE',
        provider: 'ANTHROPIC',
      })
    )
  })

  // --------------------------------------------------------------------------
  // Value clamping
  // --------------------------------------------------------------------------

  describe('validateResult clamping', () => {
    it('should clamp temperature to 0-2 range', async () => {
      mockParseLLMJson.mockReturnValue({ ...VALID_LLM_RESPONSE, temperature: 5.0 })

      const result = await autoConfigureProfile(TARGET, TEST_USER_ID)
      expect(result.temperature).toBe(2)
    })

    it('should clamp negative temperature to 0', async () => {
      mockParseLLMJson.mockReturnValue({ ...VALID_LLM_RESPONSE, temperature: -1 })

      const result = await autoConfigureProfile(TARGET, TEST_USER_ID)
      expect(result.temperature).toBe(0)
    })

    it('should clamp topP to 0-1 range', async () => {
      mockParseLLMJson.mockReturnValue({ ...VALID_LLM_RESPONSE, topP: 1.5 })

      const result = await autoConfigureProfile(TARGET, TEST_USER_ID)
      expect(result.topP).toBe(1)
    })

    it('should clamp negative topP to 0', async () => {
      mockParseLLMJson.mockReturnValue({ ...VALID_LLM_RESPONSE, topP: -0.5 })

      const result = await autoConfigureProfile(TARGET, TEST_USER_ID)
      expect(result.topP).toBe(0)
    })

    it('should enforce maxContext >= 1', async () => {
      mockParseLLMJson.mockReturnValue({ ...VALID_LLM_RESPONSE, maxContext: 0 })

      const result = await autoConfigureProfile(TARGET, TEST_USER_ID)
      expect(result.maxContext).toBeGreaterThanOrEqual(1)
    })

    it('should enforce maxTokens >= 1', async () => {
      mockParseLLMJson.mockReturnValue({ ...VALID_LLM_RESPONSE, maxTokens: -100 })

      const result = await autoConfigureProfile(TARGET, TEST_USER_ID)
      expect(result.maxTokens).toBeGreaterThanOrEqual(1)
    })

    it('should round maxContext to an integer', async () => {
      mockParseLLMJson.mockReturnValue({ ...VALID_LLM_RESPONSE, maxContext: 128000.7 })

      const result = await autoConfigureProfile(TARGET, TEST_USER_ID)
      expect(result.maxContext).toBe(128001)
      expect(Number.isInteger(result.maxContext)).toBe(true)
    })

    it('should use default values for NaN inputs', async () => {
      mockParseLLMJson.mockReturnValue({
        ...VALID_LLM_RESPONSE,
        maxContext: 'not-a-number',
        temperature: undefined,
        topP: null,
      })

      const result = await autoConfigureProfile(TARGET, TEST_USER_ID)
      // Defaults: maxContext=4096, temperature=0.7, topP=1
      expect(result.maxContext).toBe(4096)
      expect(result.temperature).toBe(0.7)
      expect(result.topP).toBe(1)
    })
  })

  // --------------------------------------------------------------------------
  // Web search not configured
  // --------------------------------------------------------------------------

  it('should proceed without web search, on catalog facts and model knowledge', async () => {
    mockIsWebSearchConfigured.mockResolvedValue(false)

    const result = await autoConfigureProfile(TARGET, TEST_USER_ID)

    expect(mockExecuteWebSearchTool).not.toHaveBeenCalled()
    expect(mockSendMessage).toHaveBeenCalledTimes(1)
    expect(result.searchSources).toEqual([])
    expect(result.maxContext).toBe(200000)
  })

  // --------------------------------------------------------------------------
  // No default profile
  // --------------------------------------------------------------------------

  it('should throw when no LLM is available and no catalog states the limits', async () => {
    const repos = createMockRepos({
      findDefault: jest.fn().mockResolvedValue(null),
    })
    mockGetRepositories.mockReturnValue(plainRepositoryMocks({}, repos) as never)

    await expect(autoConfigureProfile(TARGET, TEST_USER_ID)).rejects.toThrow(
      'No default connection profile configured'
    )
  })

  it('should answer from catalog facts with default sampling when no LLM is available', async () => {
    const repos = createMockRepos({
      findDefault: jest.fn().mockResolvedValue(null),
    })
    mockGetRepositories.mockReturnValue(plainRepositoryMocks({}, repos) as never)
    mockLookupModelFacts.mockResolvedValue({
      maxContext: 1_000_000,
      maxTokens: 65_536,
      sources: { maxContext: CATALOG_SOURCE, maxTokens: CATALOG_SOURCE },
    })

    const result = await autoConfigureProfile(TARGET, TEST_USER_ID)

    expect(result.maxContext).toBe(1_000_000)
    expect(result.maxTokens).toBe(65_536)
    expect(result.temperature).toBe(0.7)
    expect(result.fieldSources.temperature.kind).toBe('default')
    expect(result.fieldSources.maxContext).toEqual(CATALOG_SOURCE)
  })

  // --------------------------------------------------------------------------
  // Cheap LLM fallback on parse failure
  // --------------------------------------------------------------------------

  it('should fall back to cheap LLM repair when primary JSON parsing fails', async () => {
    // First call to parseLLMJson throws (primary parse failure)
    mockParseLLMJson
      .mockImplementationOnce(() => {
        throw new Error('Invalid JSON')
      })
      // Second call succeeds (cheap LLM repair output)
      .mockReturnValueOnce(VALID_LLM_RESPONSE)

    const cheapSendMessage = jest.fn().mockResolvedValue({
      content: JSON.stringify(VALID_LLM_RESPONSE),
      usage: { promptTokens: 100, completionTokens: 50 },
    })

    // The cheap LLM provider is set up via getCheapLLMProvider
    mockGetCheapLLMProvider.mockReturnValue({
      provider: 'OPENAI',
      modelName: 'gpt-4o-mini',
      baseUrl: undefined,
      isLocal: false,
      connectionProfileId: 'profile-1',
    })

    // createLLMProvider is called twice: once for primary, once for cheap
    mockCreateLLMProvider
      .mockResolvedValueOnce(providerWith(mockSendMessage))
      .mockResolvedValueOnce(providerWith(cheapSendMessage))

    const result = await autoConfigureProfile(TARGET, TEST_USER_ID)

    expect(mockGetCheapLLMProvider).toHaveBeenCalled()
    expect(cheapSendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ temperature: 0.1, maxTokens: 500 + REASONING_HEADROOM_TOKENS }),
      'sk-test-key'
    )
    expect(result.maxContext).toBe(200000)
  })

  it('should throw when both primary and cheap LLM parsing fail', async () => {
    mockParseLLMJson.mockImplementation(() => {
      throw new Error('Invalid JSON')
    })

    mockGetCheapLLMProvider.mockReturnValue({
      provider: 'OPENAI',
      modelName: 'gpt-4o-mini',
      baseUrl: undefined,
      isLocal: false,
      connectionProfileId: 'profile-1',
    })

    const cheapSendMessage = jest.fn().mockResolvedValue({
      content: 'totally broken response',
      usage: { promptTokens: 100, completionTokens: 50 },
    })

    mockCreateLLMProvider
      .mockResolvedValueOnce(providerWith(mockSendMessage))
      .mockResolvedValueOnce(providerWith(cheapSendMessage))

    // With a single candidate (the default), the wrapper summarises the one attempt
    // and surfaces the underlying parse failure.
    await expect(autoConfigureProfile(TARGET, TEST_USER_ID)).rejects.toThrow(
      'no LLM could estimate them'
    )
    await expect(autoConfigureProfile(TARGET, TEST_USER_ID)).rejects.toThrow(
      'Failed to parse response from ANTHROPIC'
    )
  })

  // --------------------------------------------------------------------------
  // Cross-provider fallback
  // --------------------------------------------------------------------------

  it('should fall back to another provider when the default profile fails', async () => {
    const defaultProfile = createMockDefaultProfile()
    const fallbackProfile = {
      id: 'profile-2',
      name: 'OpenAI Fallback',
      provider: 'OPENAI',
      modelName: 'gpt-5',
      apiKeyId: 'key-2',
      baseUrl: null,
      userId: TEST_USER_ID,
      isDefault: false,
      modelClass: 'Deep',
      parameters: {},
    }

    const repos = createMockRepos({
      findApiKeyById: jest.fn().mockImplementation((id: string) =>
        Promise.resolve({ key_value: id === 'key-1' ? 'sk-default' : 'sk-fallback' })
      ),
      findAll: jest.fn().mockResolvedValue([defaultProfile, fallbackProfile]),
    })
    mockGetRepositories.mockReturnValue(plainRepositoryMocks({}, repos) as never)

    const failingSend = jest.fn().mockRejectedValue(new Error('429 rate_limit_exceeded'))
    const succeedingSend = jest.fn().mockResolvedValue({
      content: JSON.stringify(VALID_LLM_RESPONSE),
      usage: { promptTokens: 500, completionTokens: 100 },
    })

    mockCreateLLMProvider
      .mockResolvedValueOnce(providerWith(failingSend))
      .mockResolvedValueOnce(providerWith(succeedingSend))

    const result = await autoConfigureProfile(TARGET, TEST_USER_ID)

    expect(failingSend).toHaveBeenCalledTimes(1)
    expect(succeedingSend).toHaveBeenCalledTimes(1)
    expect(mockCreateLLMProvider).toHaveBeenNthCalledWith(1, 'ANTHROPIC', undefined)
    expect(mockCreateLLMProvider).toHaveBeenNthCalledWith(2, 'OPENAI', undefined)
    expect(result.maxContext).toBe(200000)
  })

  // --------------------------------------------------------------------------
  // Search source collection
  // --------------------------------------------------------------------------

  it('should collect source URLs from both web search result sets', async () => {
    const specsUrls = ['https://docs.anthropic.com/specs', 'https://example.com/model-card']
    const settingsUrls = ['https://blog.example.com/settings-guide']

    mockExecuteWebSearchTool
      .mockResolvedValueOnce(createSuccessfulSearchResult(specsUrls))
      .mockResolvedValueOnce(createSuccessfulSearchResult(settingsUrls))

    const result = await autoConfigureProfile(TARGET, TEST_USER_ID)

    expect(result.searchSources).toEqual(expect.arrayContaining(specsUrls))
    expect(result.searchSources).toEqual(expect.arrayContaining(settingsUrls))
    expect(result.searchSources).toHaveLength(3)
  })

  it('should return empty search sources when web searches fail', async () => {
    mockExecuteWebSearchTool.mockResolvedValue(FAILED_SEARCH_WITH_NULL_RESULTS)

    const result = await autoConfigureProfile(TARGET, TEST_USER_ID)

    expect(result.searchSources).toEqual([])
  })

  // --------------------------------------------------------------------------
  // Model class validation
  // --------------------------------------------------------------------------

  describe('model class assignment', () => {
    it('should derive the class from the final limits, not from the LLM', async () => {
      mockParseLLMJson.mockReturnValue({ ...VALID_LLM_RESPONSE, maxContext: 32000, maxTokens: 4000, modelClass: 'Deep' })

      const result = await autoConfigureProfile(TARGET, TEST_USER_ID)
      expect(result.modelClass).toBe('Compact')
      expect(result.fieldSources.modelClass.kind).toBe('derived')
    })
  })

  // --------------------------------------------------------------------------
  // Capability (#776)
  // --------------------------------------------------------------------------

  describe('capability', () => {
    it("should take the analysis model's judgment, whatever the window", async () => {
      mockParseLLMJson.mockReturnValue({ ...VALID_LLM_RESPONSE, maxContext: 1_000_000, capability: 'Light' })

      const result = await autoConfigureProfile(TARGET, TEST_USER_ID)
      expect(result.modelClass).toBe('Deep')
      expect(result.capability).toBe('light')
      expect(result.fieldSources.capability.kind).toBe('estimated')
    })

    it.each([[undefined], [null], ['enormous'], [3]])('should leave capability unknown for %p', async (value) => {
      mockParseLLMJson.mockReturnValue({ ...VALID_LLM_RESPONSE, capability: value })

      const result = await autoConfigureProfile(TARGET, TEST_USER_ID)
      expect(result.capability).toBeNull()
      expect(result.fieldSources.capability.kind).toBe('default')
    })

    it('should say the analysis model could not tell, apart from no model answering', async () => {
      mockParseLLMJson.mockReturnValue({ ...VALID_LLM_RESPONSE, capability: null })
      const result = await autoConfigureProfile(TARGET, TEST_USER_ID)
      expect(result.fieldSources.capability.label).toContain('could not tell')
    })

    it("should show the model's price beside its siblings, dearest first", async () => {
      mockParseLLMJson.mockReturnValue(VALID_LLM_RESPONSE)
      const price = (modelId: string, promptCostPer1M: number, completionCostPer1M: number) => ({
        modelId,
        provider: TARGET.provider,
        name: modelId,
        promptCostPer1M,
        completionCostPer1M,
      })
      mockFindPublicModel.mockResolvedValue(price('maker/' + TARGET.modelName, 1, 5) as never)
      mockFindPublicSiblings.mockResolvedValue([
        price('maker/small', 0.1, 0.4),
        price('maker/large', 5, 25),
        price('maker/larger', 6, 30),
        price('maker/free', 0, 0),
        price('maker/large:batch', 2.5, 12.5),
      ] as never)
      const send = jest.fn().mockResolvedValue({ content: '{}', usage: {} })
      mockCreateLLMProvider.mockResolvedValue({ sendMessage: send } as never)

      await autoConfigureProfile(TARGET, TEST_USER_ID)
      const user = (send.mock.calls[0] as any[])[0].messages[1].content as string
      expect(user).toContain('## Prices (for judging capability)')
      expect(user).toContain('- maker/' + TARGET.modelName + ': $1.00 input, $5.00 output')
      expect(user.indexOf('- maker/large:')).toBeLessThan(user.indexOf('- maker/small:'))
      // A free listing has no price to rank by, and a `:batch` one is the same model again.
      expect(user).not.toContain('maker/free')
      expect(user).not.toContain(':batch')
      expect(user).toContain("2 of the same maker's 3 other listed models cost more than this one and 1 cost less")
    })

    it('should leave the prices out when the model has none, or the list cannot be read', async () => {
      mockParseLLMJson.mockReturnValue(VALID_LLM_RESPONSE)
      const send = jest.fn().mockResolvedValue({ content: '{}', usage: {} })
      mockCreateLLMProvider.mockResolvedValue({ sendMessage: send } as never)

      mockFindPublicModel.mockResolvedValue(null)
      await autoConfigureProfile(TARGET, TEST_USER_ID)
      mockFindPublicModel.mockRejectedValue(new Error('offline'))
      await autoConfigureProfile(TARGET, TEST_USER_ID)

      expect(send).toHaveBeenCalledTimes(2)
      for (const call of send.mock.calls as any[][]) {
        expect(call[0].messages[1].content).not.toContain('## Prices')
      }
    })

    it('should ask the analysis model for it by name', async () => {
      mockParseLLMJson.mockReturnValue(VALID_LLM_RESPONSE)
      const send = jest.fn().mockResolvedValue({ content: '{}', usage: {} })
      mockCreateLLMProvider.mockResolvedValue({ sendMessage: send } as never)

      await autoConfigureProfile(TARGET, TEST_USER_ID)
      const system = (send.mock.calls[0] as any[])[0].messages[0].content as string
      expect(system).toContain('"capability"')
      expect(system).toContain('"light", "workhorse", "flagship"')
    })
  })

  // --------------------------------------------------------------------------
  // Catalog facts
  // --------------------------------------------------------------------------

  describe('catalog facts', () => {
    const facts: ModelFacts = {
      maxContext: 1_048_576,
      maxTokens: 65_536,
      supportsTools: true,
      supportsImages: true,
      sources: {
        maxContext: CATALOG_SOURCE,
        maxTokens: CATALOG_SOURCE,
        supportsTools: CATALOG_SOURCE,
        supportsImages: CATALOG_SOURCE,
      },
    }

    it('should look facts up on the target route, key and base URL included', async () => {
      await autoConfigureProfile(
        { provider: 'NANOGPT', modelName: 'google/gemini-2.5-pro', baseUrl: 'https://example.test/v1', apiKeyId: 'key-1' },
        TEST_USER_ID
      )

      expect(mockLookupModelFacts).toHaveBeenCalledWith({
        provider: 'NANOGPT',
        modelName: 'google/gemini-2.5-pro',
        apiKey: 'sk-test-key',
        baseUrl: 'https://example.test/v1',
        routeProfileIds: [],
      })
    })

    it('should load the target key through the provider target, with the provider and base URL the request names', async () => {
      await autoConfigureProfile(
        { provider: 'NANOGPT', modelName: 'google/gemini-2.5-pro', baseUrl: 'https://example.test/v1', apiKeyId: 'key-1' },
        TEST_USER_ID
      )

      expect(mockResolveProviderTarget).toHaveBeenCalledTimes(1)
      const [, input, options] = mockResolveProviderTarget.mock.calls[0]
      expect(input).toEqual({ provider: 'NANOGPT', apiKeyId: 'key-1', baseUrl: 'https://example.test/v1' })
      expect(options).toEqual({ baseUrlOptional: true, keyOptional: true })
    })

    it('should send no key, and still answer, when the target refuses a key saved for another provider', async () => {
      mockResolveProviderTarget.mockResolvedValue({
        ok: false,
        status: 400,
        message: 'API key provider does not match the requested provider',
      })

      const result = await autoConfigureProfile(
        { provider: 'NANOGPT', modelName: 'google/gemini-2.5-pro', baseUrl: 'https://example.test/v1', apiKeyId: 'key-1' },
        TEST_USER_ID
      )

      expect(mockLookupModelFacts).toHaveBeenCalledWith(expect.objectContaining({ provider: 'NANOGPT', apiKey: '' }))
      expect(result.maxContext).toBeGreaterThan(0)
    })

    it('should not ask the provider target when the target names no key', async () => {
      await autoConfigureProfile({ provider: 'NANOGPT', modelName: 'google/gemini-2.5-pro' }, TEST_USER_ID)

      expect(mockResolveProviderTarget).not.toHaveBeenCalled()
      expect(mockLookupModelFacts).toHaveBeenCalledWith(expect.objectContaining({ apiKey: '' }))
    })

    it('should hand over the profiles on the same route as the observed-tool evidence', async () => {
      const route = { provider: 'GOOGLE', modelName: 'gemini-2.5-pro', baseUrl: null }
      mockGetRepositories.mockReturnValue(plainRepositoryMocks({}, createMockRepos({
        findAll: jest.fn().mockResolvedValue([
          { ...createMockDefaultProfile(), id: 'g-1', ...route },
          { ...createMockDefaultProfile(), id: 'g-2', ...route, baseUrl: '' },
          { ...createMockDefaultProfile(), id: 'g-other-url', ...route, baseUrl: 'https://proxy.test/v1' },
          { ...createMockDefaultProfile(), id: 'nano', provider: 'NANOGPT', modelName: 'gemini-2.5-pro', baseUrl: null },
        ]),
      })) as never)

      await autoConfigureProfile({ provider: 'GOOGLE', modelName: 'gemini-2.5-pro' }, TEST_USER_ID)

      expect(mockLookupModelFacts.mock.calls[0][0].routeProfileIds).toEqual(['g-1', 'g-2'])
    })

    it('should recommend Simple JSON and name the evidence when native tools are observed failing', async () => {
      const observed = { kind: 'observed' as const, label: 'observed in your last 8 native tool calls on this route (6 failed)' }
      mockLookupModelFacts.mockResolvedValue({
        ...facts,
        supportsTools: false,
        sources: { ...facts.sources, supportsTools: observed },
        toolReliability: { sampled: 20, ok: 2, failed: 6, verdict: 'unreliable' },
      })

      const result = await autoConfigureProfile({ provider: 'GOOGLE', modelName: 'gemini-2.5-pro' }, TEST_USER_ID)

      expect(result.supportsTools).toBe(false)
      expect(result.pseudoToolMode).toBe('simple-json')
      expect(result.fieldSources.supportsTools).toEqual(observed)
      expect(profileUpdateFromAutoConfigure({ parameters: {}, pseudoToolMode: 'auto', isDangerousCompatible: false }, result).update.pseudoToolMode).toBe('simple-json')
      expect(profileUpdateFromAutoConfigure({ parameters: {}, pseudoToolMode: 'text-block', isDangerousCompatible: false }, result).update).not.toHaveProperty('pseudoToolMode')
    })

    it('should let facts outrank the LLM estimate and report their source', async () => {
      mockLookupModelFacts.mockResolvedValue(facts)

      const result = await autoConfigureProfile(TARGET, TEST_USER_ID)

      expect(result.maxContext).toBe(1_048_576)
      expect(result.maxTokens).toBe(65_536)
      expect(result.fieldSources.maxContext).toEqual(CATALOG_SOURCE)
      expect(result.temperature).toBe(0.85)
      expect(result.fieldSources.temperature.kind).toBe('estimated')
      expect(result.supportsTools).toBe(true)
      expect(result.supportsImages).toBe(true)
      expect(result.pseudoToolMode).toBeNull()
      expect(result.modelClass).toBe('Deep')
    })

    it('should skip the specifications search when the limits are known', async () => {
      mockLookupModelFacts.mockResolvedValue(facts)

      await autoConfigureProfile(TARGET, TEST_USER_ID)

      expect(mockExecuteWebSearchTool).toHaveBeenCalledTimes(1)
      expect((mockExecuteWebSearchTool.mock.calls[0][0] as { query: string }).query).toContain('temperature')
      const userPrompt = (mockSendMessage.mock.calls[0][0] as { messages: Array<{ content: string }> }).messages[1].content
      expect(userPrompt).toContain('maxContext: 1048576')
    })

    it('should search an aggregator model by its upstream name, not the router', async () => {
      await autoConfigureProfile({ provider: 'NANOGPT', modelName: 'google/gemini-2.5-pro' }, TEST_USER_ID)

      const query = (mockExecuteWebSearchTool.mock.calls[0][0] as { query: string }).query
      expect(query).toContain('google gemini-2.5-pro')
      expect(query).not.toContain('NANOGPT')
    })

    it('should recommend Simple JSON when the route has no native tool calling', async () => {
      mockLookupModelFacts.mockResolvedValue({ ...facts, supportsTools: false })

      const result = await autoConfigureProfile(TARGET, TEST_USER_ID)
      expect(result.pseudoToolMode).toBe('simple-json')
    })

    it('should report tool and image support as unknown when no catalog states them', async () => {
      const result = await autoConfigureProfile(TARGET, TEST_USER_ID)

      expect(result.supportsTools).toBeNull()
      expect(result.supportsImages).toBeNull()
      expect(result.pseudoToolMode).toBeNull()
    })

    it('should never let the output limit exceed the context window', async () => {
      mockParseLLMJson.mockReturnValue({ ...VALID_LLM_RESPONSE, maxContext: 8000, maxTokens: 32000 })

      const result = await autoConfigureProfile(TARGET, TEST_USER_ID)
      // Capped to the window, then lowered: a limit that is the whole window leaves no room for a prompt.
      expect(result.maxTokens).toBe(4000)
    })

    it('should lower an output limit that is nearly the whole window, and say so', async () => {
      mockLookupModelFacts.mockResolvedValue({
        ...facts,
        maxContext: 262_144,
        maxTokens: 262_134,
      })

      const result = await autoConfigureProfile(TARGET, TEST_USER_ID)

      expect(result.maxContext).toBe(262_144)
      expect(result.maxTokens).toBe(131_072)
      expect(result.fieldSources.maxTokens.kind).toBe('derived')
      expect(result.fieldSources.maxTokens.label).toContain('262,134')
      // The class still follows the model's stated limits.
      expect(result.modelClass).toBe(deriveModelClass(262_144, 262_134))
    })
  })
})

describe('practicalMaxTokens', () => {
  it('should leave an ordinary limit alone and halve one above 90% of the window', () => {
    expect(practicalMaxTokens(200_000, 128_000)).toBe(128_000)
    expect(practicalMaxTokens(100_000, 90_000)).toBe(90_000)
    expect(practicalMaxTokens(100_000, 90_001)).toBe(50_000)
    expect(practicalMaxTokens(262_144, 262_134)).toBe(131_072)
  })
})

describe('deriveModelClass', () => {
  it('should pick the smallest class that holds both limits', () => {
    expect(deriveModelClass(32000, 4000)).toBe('Compact')
    expect(deriveModelClass(32000, 8000)).toBe('Standard')
    expect(deriveModelClass(200000, 8192)).toBe('Extended')
  })

  it('should put a model between 200,000 and 400,000 tokens in Expansive, and a larger one in Deep', () => {
    expect(deriveModelClass(262144, 32768)).toBe('Expansive')
    expect(deriveModelClass(400000, 128000)).toBe('Expansive')
    expect(deriveModelClass(400001, 128000)).toBe('Deep')
    expect(deriveModelClass(1000000, 64000)).toBe('Deep')
  })

  it('should fall back to the largest class when nothing holds the limits', () => {
    expect(deriveModelClass(50_000_000, 1_000_000)).toBe('Deep')
  })
})

describe('profileUpdateFromAutoConfigure', () => {
  const ESTIMATE = { kind: 'estimated' as const, label: 'a guess' }
  const FALLBACK = { kind: 'default' as const, label: 'nothing better' }
  const sourced = (source: typeof ESTIMATE | typeof FALLBACK) =>
    ({ temperature: source, topP: source, isDangerousCompatible: source }) as AutoConfigureResult['fieldSources']

  const base: AutoConfigureResult = {
    maxContext: 200000,
    maxTokens: 8192,
    temperature: 0.8,
    topP: 0.9,
    isDangerousCompatible: false,
    modelClass: 'Extended',
    capability: null,
    supportsTools: null,
    supportsImages: null,
    pseudoToolMode: null,
    fieldSources: sourced(ESTIMATE),
    searchSources: [],
  }
  /** What the service answers when no model did: figures of its own, marked as defaults. */
  const unanswered: AutoConfigureResult = { ...base, temperature: 0.7, topP: 1, fieldSources: sourced(FALLBACK) }
  const plain = { parameters: {}, pseudoToolMode: 'auto' as const, isDangerousCompatible: false }

  it('fills in sampling where the profile has none, beside its other parameters', () => {
    const { update, kept } = profileUpdateFromAutoConfigure({ ...plain, parameters: { seed: 7 } }, base)
    expect(update.parameters).toEqual({ seed: 7, temperature: 0.8, max_tokens: 8192, top_p: 0.9 })
    expect(update).not.toHaveProperty('supportsImageUpload')
    expect(update).not.toHaveProperty('pseudoToolMode')
    expect(kept).toEqual([])
  })

  it('keeps the sampling the person changed, and replaces only its Max Tokens', () => {
    const parameters = { temperature: 0.4, top_p: 0.5, max_tokens: 100 }
    const { update, kept } = profileUpdateFromAutoConfigure({ ...plain, parameters }, base)
    expect(update.parameters).toEqual({ temperature: 0.4, top_p: 0.5, max_tokens: 8192 })
    expect(kept).toEqual(['temperature', 'topP'])
  })

  it('judges temperature and Top P each by itself', () => {
    const { update, kept } = profileUpdateFromAutoConfigure({ ...plain, parameters: { temperature: 0.4 } }, base)
    expect(update.parameters).toEqual({ temperature: 0.4, max_tokens: 8192, top_p: 0.9 })
    expect(kept).toEqual(['temperature'])
  })

  it('counts a zero, a number written as text and the other spelling of Top P as values', () => {
    const parameters = { temperature: 0, topP: '0.5' }
    const { update, kept } = profileUpdateFromAutoConfigure({ ...plain, parameters }, base)
    expect(update.parameters).toEqual({ temperature: 0, topP: '0.5', max_tokens: 8192 })
    expect(kept).toEqual(['temperature', 'topP'])
  })

  it.each([
    ['as the form saves them', { temperature: initialFormState.temperature, top_p: initialFormState.topP }],
    ['as numbers', { temperature: 1, top_p: 1.0 }],
    ['as text', { temperature: '1', top_p: '1.0' }],
    ['with the other spelling of Top P', { temperature: 1, topP: 1 }],
  ])('replaces sampling still at the starting values of the form, and does not list it: %s', (_how, parameters) => {
    const { update, kept } = profileUpdateFromAutoConfigure({ ...plain, parameters }, base)
    const saved = update.parameters as Record<string, unknown>
    expect(resolveSamplingParams(saved)).toEqual({ temperature: 0.8, topP: 0.9, maxTokens: 8192 })
    expect(kept).toEqual([])
  })

  it.each([
    ['temperature', { temperature: 0.4, top_p: 1 }, { temperature: 0.4, top_p: 0.9, max_tokens: 8192 }],
    ['topP', { temperature: 1, top_p: 0.5 }, { temperature: 0.8, top_p: 0.5, max_tokens: 8192 }],
  ])('keeps the one that was changed and replaces the one at its starting value: %s changed', (changed, parameters, expected) => {
    const { update, kept } = profileUpdateFromAutoConfigure({ ...plain, parameters }, base)
    expect(update.parameters).toEqual(expected)
    expect(kept).toEqual([changed])
  })

  it.each([
    ['numbers', { temperature: 1, top_p: 1 }],
    ['text', { temperature: '1', top_p: '1' }],
  ])('leaves starting values as they are, unlisted, when no model answered: %s', (_how, parameters) => {
    const { update, kept } = profileUpdateFromAutoConfigure({ ...plain, parameters }, unanswered)
    expect(update.parameters).toEqual({ ...parameters, max_tokens: 8192 })
    expect(kept).toEqual([])
  })

  it('counts null as no value', () => {
    const { update } = profileUpdateFromAutoConfigure({ ...plain, parameters: { temperature: null, top_p: null } }, base)
    expect(update.parameters).toEqual({ temperature: 0.8, top_p: 0.9, max_tokens: 8192 })
  })

  it('saves no sampling of its own invention when no model answered', () => {
    const { update, kept } = profileUpdateFromAutoConfigure(plain, unanswered)
    expect(update.parameters).toEqual({ max_tokens: 8192 })
    expect(kept).toEqual([])
  })

  it.each([
    ['set, and no model answered', true, unanswered, ['isDangerousCompatible']],
    ['set, and the model is judged moderated', true, base, ['isDangerousCompatible']],
    ['set, and the model is judged uncensored', true, { ...base, isDangerousCompatible: true }, ['isDangerousCompatible']],
    ['not set, and the model is judged uncensored', false, { ...base, isDangerousCompatible: true }, ['isDangerousCompatible']],
    ['not set, and no model answered', false, unanswered, []],
    ['not set, and the model is judged moderated', false, base, []],
  ])('never writes the Uncensored mark: %s', (_when, isDangerousCompatible, result, expected) => {
    const { update, kept } = profileUpdateFromAutoConfigure({ ...plain, isDangerousCompatible }, result)
    expect(update).not.toHaveProperty('isDangerousCompatible')
    expect(kept).toEqual(expected)
  })

  it('should record the class as derived', () => {
    const { update } = profileUpdateFromAutoConfigure(plain, base)
    expect(update.modelClass).toBe('Extended')
    expect(update.modelClassSource).toBe('derived')
  })

  it('should write capability only when the analysis judged one', () => {
    expect(profileUpdateFromAutoConfigure(plain, base).update).not.toHaveProperty('capability')
    expect(profileUpdateFromAutoConfigure(plain, { ...base, capability: 'flagship' }).update.capability).toBe('flagship')
  })

  it('should write image support only when a catalog states it', () => {
    expect(profileUpdateFromAutoConfigure(plain, { ...base, supportsImages: false }).update.supportsImageUpload).toBe(false)
  })

  it('should move tool mode to Simple JSON from auto or native only, and say when it did not', () => {
    const noTools = { ...base, supportsTools: false, pseudoToolMode: 'simple-json' as const }
    const from = (pseudoToolMode: 'auto' | 'native' | 'simple-json' | 'text-block') =>
      profileUpdateFromAutoConfigure({ ...plain, pseudoToolMode }, noTools)
    expect(from('auto')).toMatchObject({ update: { pseudoToolMode: 'simple-json' }, kept: [] })
    expect(from('native')).toMatchObject({ update: { pseudoToolMode: 'simple-json' }, kept: [] })
    expect(from('simple-json').update).not.toHaveProperty('pseudoToolMode')
    expect(from('simple-json').kept).toEqual([])
    expect(from('text-block').update).not.toHaveProperty('pseudoToolMode')
    expect(from('text-block').kept).toEqual(['pseudoToolMode'])
  })

  it('should leave a hand-picked Simple JSON alone when the catalog claims native tools', () => {
    const { update, kept } = profileUpdateFromAutoConfigure({ ...plain, pseudoToolMode: 'simple-json' }, { ...base, supportsTools: true })
    expect(update).not.toHaveProperty('pseudoToolMode')
    expect(kept).toEqual([])
  })
})
