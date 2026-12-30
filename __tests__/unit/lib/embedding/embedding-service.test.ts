/**
 * Unit tests for the embedding service introduced after 1.5-dev.
 * Validates provider-specific calls, fallbacks, and similarity helpers.
 */

// Unmock the embedding service since jest.setup.ts mocks it globally,
// but this test needs the real module to test its actual behavior.
jest.unmock('@/lib/embedding/embedding-service')

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))
jest.mock('@/lib/plugins/provider-registry', () => ({
  providerRegistry: {
    createEmbeddingProvider: jest.fn(),
    getProvider: jest.fn(),
  },
}))
jest.mock('@/lib/plugins/loader', () => ({
  ...jest.requireActual('@/lib/plugins/loader'),
  initializePlugins: jest.fn(async () => ({
    kind: 'loaded',
    stats: { total: 0, enabled: 0, disabled: 0, errors: 0 },
    warnings: [],
    errors: [],
    unreadFolders: [],
  })),
  isPluginSystemInitialized: jest.fn(() => true),
}))
jest.mock('@quilltap/plugin-sdk', () => ({
  isLocalEmbeddingProvider: jest.fn(),
}))

import * as embeddingService from '@/lib/embedding/embedding-service'
import { getRepositories } from '@/lib/repositories/factory'
import { providerRegistry } from '@/lib/plugins/provider-registry'
import { isLocalEmbeddingProvider } from '@quilltap/plugin-sdk'
import type { EmbeddingProfile } from '@/lib/schemas/types'
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'
import { useFakeRepositories } from '../../../helpers/fake-repositories'

const {
  EmbeddingError,
  getDefaultEmbeddingProfile,
  getEmbeddingProfile,
  generateEmbedding,
  generateEmbeddingForUser,
  extractSearchTerms,
  cosineSimilarity,
  textSimilarity,
  isEmbeddingAvailable,
} = embeddingService

const mockGetRepositories = getRepositories as jest.MockedFunction<typeof getRepositories>
const mockIsLocalEmbeddingProvider = isLocalEmbeddingProvider as jest.MockedFunction<typeof isLocalEmbeddingProvider>
const mockCreateEmbeddingProvider = providerRegistry.createEmbeddingProvider as jest.MockedFunction<typeof providerRegistry.createEmbeddingProvider>
const mockGetProvider = providerRegistry.getProvider as jest.MockedFunction<typeof providerRegistry.getProvider>

const now = new Date().toISOString()
const userId = '11111111-1111-1111-1111-111111111111'

const mockRepos = {
  embeddingProfiles: {
    findDefault: jest.fn(),
    findById: jest.fn(),
    findAll: jest.fn(),
  },
  connections: {
    findApiKeyById: jest.fn(),
  },
}

function makeProfile(overrides: Partial<EmbeddingProfile> = {}): EmbeddingProfile {
  return {
    id: 'profile-1',
    name: 'Default Embedding',
    provider: 'OPENAI',
    apiKeyId: 'key-1',
    baseUrl: 'https://api.openai.com/v1',
    modelName: 'text-embedding-3-small',
    dimensions: 1536,
    normalizeL2: false,
    isDefault: true,
    tags: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  }
}

function createMockEmbeddingProvider(embedding: number[]) {
  return {
    generateEmbedding: jest.fn().mockResolvedValue({
      embedding,
      model: 'test-model',
      dimensions: embedding.length,
    }),
  }
}

describe('embedding service', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockGetRepositories.mockReturnValue(mockRepos as any)
    mockRepos.embeddingProfiles.findDefault.mockResolvedValue(null)
    mockRepos.embeddingProfiles.findById.mockResolvedValue(null)
    mockRepos.embeddingProfiles.findAll.mockResolvedValue([])
    mockRepos.connections.findApiKeyById.mockResolvedValue(null)
    mockRepos.connections.findApiKeyById.mockResolvedValue(null)
    mockIsLocalEmbeddingProvider.mockReturnValue(false)
  })

  it('calls OpenAI embeddings API when provider is OPENAI', async () => {
    const profile = makeProfile()
    mockRepos.connections.findApiKeyById.mockResolvedValue({
      key_value: 'sk-test',
    })

    // Use a unit-length fixture so the service's L2 normalisation is a no-op
    // and we can assert exact output.
    const mockProvider = createMockEmbeddingProvider([1, 0, 0])
    mockCreateEmbeddingProvider.mockReturnValue(mockProvider as any)
    mockGetProvider.mockReturnValue({ config: { requiresApiKey: true } } as any)

    const embedding = await generateEmbedding('hello world', profile)

    expect(mockCreateEmbeddingProvider).toHaveBeenCalledWith('OPENAI', profile.baseUrl)
    expect(mockProvider.generateEmbedding).toHaveBeenCalledWith(
      'hello world',
      profile.modelName,
      'sk-test',
      { dimensions: profile.dimensions }
    )
    expect(embedding.embedding).toBeInstanceOf(Float32Array)
    expect(Array.from(embedding.embedding)).toEqual([1, 0, 0])
    expect(embedding.provider).toBe('OPENAI')
  })

  it('calls Ollama embedding endpoint when provider is OLLAMA', async () => {
    const profile = makeProfile({
      provider: 'OLLAMA',
      baseUrl: 'http://localhost:11434',
      apiKeyId: null,
    })

    const mockProvider = createMockEmbeddingProvider([0.5, 0.4, 0.3])
    mockCreateEmbeddingProvider.mockReturnValue(mockProvider as any)
    mockGetProvider.mockReturnValue({ config: { requiresApiKey: false } } as any)

    const embedding = await generateEmbedding('text to embed', profile)

    expect(mockCreateEmbeddingProvider).toHaveBeenCalledWith('OLLAMA', profile.baseUrl)
    expect(embedding.provider).toBe('OLLAMA')
    expect(embedding.embedding.length).toBe(3)
  })

  it('throws when OpenAI profile lacks an API key', async () => {
    const profile = makeProfile({ apiKeyId: null })
    mockGetProvider.mockReturnValue({ config: { requiresApiKey: true } } as any)
    mockCreateEmbeddingProvider.mockReturnValue({
      generateEmbedding: jest.fn(),
    } as any)

    await expect(generateEmbedding('missing key', profile)).rejects.toThrow('No API key found')
  })

  it.each([
    ['an Error', new Error('connect ECONNREFUSED 127.0.0.1:11434'), 'connect ECONNREFUSED 127.0.0.1:11434'],
    ['a plain value', { message: 'model not found' }, 'model not found'],
  ])('names a provider that rejects with %s as an embedding failure', async (_what, thrown, reason) => {
    const profile = makeProfile({ provider: 'OLLAMA', apiKeyId: null })
    mockCreateEmbeddingProvider.mockReturnValue({ generateEmbedding: jest.fn().mockRejectedValue(thrown) } as any)
    mockGetProvider.mockReturnValue({ config: { requiresApiKey: false } } as any)

    const failure = await generateEmbedding('text', profile).catch((error) => error)

    expect(failure).toBeInstanceOf(EmbeddingError)
    expect(failure.provider).toBe('OLLAMA')
    expect(failure.message).toBe(`Embedding failed for provider OLLAMA: ${reason}`)
    expect(failure.originalError.message).toBe(reason)
  })

  it('names a provider that is not there as an embedding failure', async () => {
    mockCreateEmbeddingProvider.mockImplementation(() => {
      throw new Error("Embedding provider 'GONE' not found")
    })

    await expect(generateEmbedding('text', makeProfile({ provider: 'GONE' }))).rejects.toBeInstanceOf(EmbeddingError)
  })

  it.each(['OPENAI', 'BUILTIN'])('leaves a failed read of the database what it is (%s)', async (provider) => {
    const repos = useFakeRepositories({})
    repos.failReads('connections', 'findApiKeyById')
    repos.failReads('tfidfVocabularies', 'findByProfileId')
    mockCreateEmbeddingProvider.mockReturnValue(createMockEmbeddingProvider([1, 0]) as any)
    mockGetProvider.mockReturnValue({ config: { requiresApiKey: true } } as any)

    // The strict scope memory admission embeds in.
    await expect(withStrictRepositoryFailures(() => generateEmbedding('text', makeProfile({ provider }))))
      .rejects.toMatchObject({ name: 'RepositoryReadError', code: 'READ_FAILED' })
  })

  it('selects explicit profile IDs before using defaults', async () => {
    const profile = makeProfile({ id: 'profile-abc', provider: 'OLLAMA', baseUrl: 'http://localhost:11434', apiKeyId: null })
    mockRepos.embeddingProfiles.findById.mockResolvedValue(profile)

    // [0.6, 0.8] is already unit length — normalisation is a no-op.
    const mockProvider = createMockEmbeddingProvider([0.6, 0.8])
    mockCreateEmbeddingProvider.mockReturnValue(mockProvider as any)
    mockGetProvider.mockReturnValue({ config: { requiresApiKey: false } } as any)

    const result = await generateEmbeddingForUser('text', profile.id)
    expect(Array.from(result.embedding)).toEqual([expect.closeTo(0.6, 5), expect.closeTo(0.8, 5)])
    expect(mockRepos.embeddingProfiles.findDefault).not.toHaveBeenCalled()
  })

  it('falls back to the default profile when no explicit ID is provided', async () => {
    const profile = makeProfile()
    mockRepos.embeddingProfiles.findDefault.mockResolvedValue(profile)

    mockRepos.connections.findApiKeyById.mockResolvedValue({
      key_value: 'sk-test',
    })

    // Unit-length fixture so normalisation leaves it unchanged.
    const mockProvider = createMockEmbeddingProvider([1, 0])
    mockCreateEmbeddingProvider.mockReturnValue(mockProvider as any)
    mockGetProvider.mockReturnValue({ config: { requiresApiKey: true } } as any)

    const result = await generateEmbeddingForUser('fallback text', userId)
    expect(mockCreateEmbeddingProvider).toHaveBeenCalledWith('OPENAI', profile.baseUrl)
    expect(Array.from(result.embedding)).toEqual([1, 0])
  })

  it('a strict caller whose named profile is gone never falls back to the default profile', async () => {
    // The named profile was deleted (a replace-mode restore); the default is
    // a different, working profile. An embedding job's vector is stamped as
    // the named profile's, so it must not be minted under the default.
    mockRepos.embeddingProfiles.findById.mockResolvedValue(null)
    mockRepos.embeddingProfiles.findDefault.mockResolvedValue(makeProfile({ id: 'restored-default' }))
    mockRepos.connections.findApiKeyById.mockResolvedValue({ key_value: 'sk-test' })
    const mockProvider = createMockEmbeddingProvider([1, 0])
    mockCreateEmbeddingProvider.mockReturnValue(mockProvider as any)
    mockGetProvider.mockReturnValue({ config: { requiresApiKey: true } } as any)

    await expect(
      generateEmbeddingForUser('text', 'deleted-profile', { priority: 'background', strictProfile: true })
    ).rejects.toThrow('Embedding profile deleted-profile not found')
    expect(mockRepos.embeddingProfiles.findDefault).not.toHaveBeenCalled()
    expect(mockProvider.generateEmbedding).not.toHaveBeenCalled()
  })

  it('a non-strict caller whose named profile is gone still falls back to the default profile', async () => {
    mockRepos.embeddingProfiles.findById.mockResolvedValue(null)
    mockRepos.embeddingProfiles.findDefault.mockResolvedValue(makeProfile({ id: 'the-default' }))
    mockRepos.connections.findApiKeyById.mockResolvedValue({ key_value: 'sk-test' })
    const mockProvider = createMockEmbeddingProvider([1, 0])
    mockCreateEmbeddingProvider.mockReturnValue(mockProvider as any)
    mockGetProvider.mockReturnValue({ config: { requiresApiKey: true } } as any)

    const result = await generateEmbeddingForUser('text', 'deleted-profile')
    expect(mockRepos.embeddingProfiles.findDefault).toHaveBeenCalled()
    expect(Array.from(result.embedding)).toEqual([1, 0])
  })

  it('extracts keywords and phrases for fallback search', () => {
    const result = extractSearchTerms('"exact phrase" find quick brown fox jumps')
    expect(result.exactPhrases).toEqual(['exact phrase'])
    expect(result.keywords).toEqual(expect.arrayContaining(['quick', 'brown', 'fox', 'jumps']))
    expect(result.usedEmbedding).toBe(false)
  })

  it('computes cosine similarity and keyword similarity scores', () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBe(1)

    const terms = extractSearchTerms('"hello world" quick fox')
    const score = textSimilarity(terms, 'hello world quick fox jumps over')
    expect(score).toBeGreaterThan(0)
  })

  it('reports embedding availability for the current user', async () => {
    const profile = makeProfile()
    mockRepos.embeddingProfiles.findDefault.mockResolvedValueOnce(profile)
    expect(await isEmbeddingAvailable()).toBe(true)

    mockRepos.embeddingProfiles.findDefault.mockResolvedValueOnce(null)
    expect(await isEmbeddingAvailable()).toBe(false)
  })

  it('exposes helper accessors for profiles', async () => {
    const profile = makeProfile()
    mockRepos.embeddingProfiles.findById.mockResolvedValue(profile)

    expect(await getDefaultEmbeddingProfile()).toBeNull()
    expect(await getEmbeddingProfile(profile.id)).toBe(profile)
  })

  it('retries loading plugins after PLUGIN_CHOICES_RETRY_MS when an earlier load failed and then returns the embedding (#1462)', async () => {
    const profile = makeProfile({ provider: 'OPENAI', apiKeyId: 'key-1', normalizeL2: false })
    mockRepos.connections.findApiKeyById.mockResolvedValue({ key_value: 'sk-test' })
    mockGetProvider.mockReturnValue({ config: { requiresApiKey: true } } as never)
    mockIsLocalEmbeddingProvider.mockReturnValue(false)

    const loaderMod = await import('@/lib/plugins/loader')
    const { PLUGIN_CHOICES_RETRY_MS } = loaderMod

    let nowMs = 5_000_000
    const dateSpy = jest.spyOn(Date, 'now').mockImplementation(() => nowMs)
    let failedAt: number | null = null
    let initialized = false
    let loadAttempts = 0

    jest.mocked(loaderMod.initializePlugins).mockImplementation(async () => {
      if (failedAt !== null && Date.now() - failedAt < PLUGIN_CHOICES_RETRY_MS) {
        return {
          kind: 'failed',
          stats: { total: 0, enabled: 0, disabled: 0, errors: 1 },
          warnings: [],
          errors: [{ plugin: 'system', error: 'previous failure' }],
        }
      }
      loadAttempts++
      if (loadAttempts === 1) {
        failedAt = Date.now()
        return {
          kind: 'failed',
          stats: { total: 0, enabled: 0, disabled: 0, errors: 1 },
          warnings: [],
          errors: [{ plugin: 'system', error: 'initial load failed' }],
        }
      }
      initialized = true
      return {
        kind: 'loaded',
        stats: { total: 1, enabled: 1, disabled: 0, errors: 0 },
        warnings: [],
        errors: [],
        unreadFolders: [],
      }
    })
    jest.mocked(loaderMod.isPluginSystemInitialized).mockImplementation(() => initialized)

    const mockProvider = createMockEmbeddingProvider([0.5, 0.5])
    mockCreateEmbeddingProvider.mockImplementation(() => {
      if (!initialized) {
        throw new Error('Embedding provider OPENAI not found')
      }
      return mockProvider as never
    })

    try {
      // First call fails because plugin load failed.
      await expect(generateEmbedding('hello', profile)).rejects.toThrow(/OPENAI not found/)
      expect(loadAttempts).toBe(1)

      // Inside PLUGIN_CHOICES_RETRY_MS: a second request does not start another load (#1469).
      nowMs += PLUGIN_CHOICES_RETRY_MS - 1
      await expect(generateEmbedding('hello', profile)).rejects.toThrow(/OPENAI not found/)
      expect(loadAttempts).toBe(1)

      // Advance past PLUGIN_CHOICES_RETRY_MS: next request retries the load and succeeds.
      nowMs += 2
      const result = await generateEmbedding('hello', profile)
      expect(loadAttempts).toBe(2)
      expect(Array.from(result.embedding)).toEqual([0.5, 0.5])
    } finally {
      jest.mocked(loaderMod.isPluginSystemInitialized).mockReturnValue(true)
      dateSpy.mockRestore()
    }
  })

  it('retries loading plugins after PLUGIN_CHOICES_RETRY_MS for the built-in embedding profile (#1469)', async () => {
    const profile = makeProfile({
      provider: 'BUILTIN',
      apiKeyId: null,
      baseUrl: null,
      modelName: 'tfidf-builtin',
      normalizeL2: false,
    })

    useFakeRepositories({
      tfidfVocabularies: {
        findByProfileId: async () => ({
          id: 'vocab-1',
          profileId: profile.id,
          userId,
          vocabulary: JSON.stringify({ hello: 0, world: 1 }),
          idf: JSON.stringify([1.0, 1.0]),
          avgDocLength: 2,
          vocabularySize: 2,
          includeBigrams: false,
          fittedAt: now,
          textShapeVersion: 1,
          createdAt: now,
          updatedAt: now,
        }),
      },
    })

    const loaderMod = await import('@/lib/plugins/loader')
    const { PLUGIN_CHOICES_RETRY_MS } = loaderMod

    let nowMs = 6_000_000
    const dateSpy = jest.spyOn(Date, 'now').mockImplementation(() => nowMs)
    let failedAt: number | null = null
    let initialized = false
    let loadAttempts = 0

    jest.mocked(loaderMod.initializePlugins).mockImplementation(async () => {
      if (failedAt !== null && Date.now() - failedAt < PLUGIN_CHOICES_RETRY_MS) {
        return {
          kind: 'failed',
          stats: { total: 0, enabled: 0, disabled: 0, errors: 1 },
          warnings: [],
          errors: [{ plugin: 'system', error: 'previous failure' }],
        }
      }
      loadAttempts++
      if (loadAttempts === 1) {
        failedAt = Date.now()
        return {
          kind: 'failed',
          stats: { total: 0, enabled: 0, disabled: 0, errors: 1 },
          warnings: [],
          errors: [{ plugin: 'system', error: 'initial load failed' }],
        }
      }
      initialized = true
      return {
        kind: 'loaded',
        stats: { total: 1, enabled: 1, disabled: 0, errors: 0 },
        warnings: [],
        errors: [],
        unreadFolders: [],
      }
    })
    jest.mocked(loaderMod.isPluginSystemInitialized).mockImplementation(() => initialized)

    const mockLocalProvider = {
      loadState: jest.fn(),
      generateEmbedding: jest.fn().mockReturnValue({
        embedding: [0.25, 0.75],
        model: 'tfidf-builtin',
        dimensions: 2,
      }),
    }
    mockIsLocalEmbeddingProvider.mockReturnValue(true)
    mockCreateEmbeddingProvider.mockImplementation(() => {
      if (!initialized) {
        throw new Error('Embedding provider BUILTIN not found')
      }
      return mockLocalProvider as never
    })

    try {
      await expect(generateEmbedding('hello', profile)).rejects.toThrow(/BUILTIN not found/)
      expect(loadAttempts).toBe(1)

      nowMs += PLUGIN_CHOICES_RETRY_MS - 1
      await expect(generateEmbedding('hello', profile)).rejects.toThrow(/BUILTIN not found/)
      expect(loadAttempts).toBe(1)

      nowMs += 2
      const result = await generateEmbedding('hello', profile)
      expect(loadAttempts).toBe(2)
      expect(Array.from(result.embedding)).toEqual([0.25, 0.75])
    } finally {
      jest.mocked(loaderMod.isPluginSystemInitialized).mockReturnValue(true)
      dateSpy.mockRestore()
    }
  })
})
