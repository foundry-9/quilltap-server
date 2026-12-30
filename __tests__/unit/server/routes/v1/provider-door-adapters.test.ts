/**
 * The eight old model-list and probe handlers, held to their response bodies.
 *
 * `test-connection`, `test-message`, image `list-models` and `validate-key`,
 * embedding `list-models`, `fetch-models` and `test`, and the default
 * `POST /api/v1/models` (the chat list) answer through the provider door
 * (`lib/plugins/provider-door.ts`). Each success and failure body below —
 * status, fields, their order and every message — was recorded against the
 * handlers as they were before the door, and the adapters must give the same
 * bytes. A key saved for another provider is refused for every one of them,
 * with `resolveProviderTarget`'s status and message, before the plugin is
 * asked anything.
 *
 * The plugins are fakes in the real provider registry, so the real provider
 * validation, catalogue and target checks run over them; no request leaves
 * the host. Every key string is invented.
 */

jest.mock('@/lib/plugins/loader', () => ({
  PLUGIN_CHOICES_RETRY_MS: 5_000,
  isPluginSystemInitialized: jest.fn(() => true),
  initializePlugins: jest.fn(),
}))
// The real validation and catalogue, reading the registry the test fills.
jest.mock('@/lib/plugins/provider-validation', () => jest.requireActual('@/lib/plugins/provider-validation'))
jest.mock('@/lib/embedding/embedding-service', () => ({
  ...jest.requireActual('@/lib/embedding/embedding-service'),
  generateEmbedding: jest.fn(),
}))

import { POST as connectionPOST } from '../../../../../server/routes/v1/connection-profiles/route'
import { GET as imageGET, POST as imagePOST } from '../../../../../server/routes/v1/image-profiles/route'
import { GET as embeddingGET, POST as embeddingPOST } from '../../../../../server/routes/v1/embedding-profiles/route'
import { POST as modelsPOST } from '../../../../../server/routes/v1/models/route'
import { providerRegistry } from '../../../../../lib/plugins/provider-registry'
import { createLLMProvider } from '../../../../../lib/llm'
import { createImageProvider } from '../../../../../lib/llm/plugin-factory'
import { generateEmbedding } from '../../../../../lib/embedding/embedding-service'
import { getServerSession } from '../../../../../lib/auth/session'
import { getRepositories, getRepositoriesSafe } from '../../../../../lib/repositories/factory'
import { createMockRepositoryContainer, setupAuthMocks } from '../../../lib/fixtures/mock-repositories'

const OPENAI_KEY = '11111111-1111-4111-8111-111111111111'
const ANTHROPIC_KEY = '22222222-2222-4222-8222-222222222222'
const MISSING_KEY = '99999999-9999-4999-8999-999999999999'
const INVENTED_OPENAI_VALUE = 'invented-openai-key-value'
const INVENTED_ANTHROPIC_VALUE = 'invented-anthropic-key-value'
const INVENTED_UNSAVED_VALUE = 'invented-unsaved-key-value'

const MISMATCH = 'API key provider does not match the requested provider'

const mockRepos = createMockRepositoryContainer() as any

const mockValidateApiKey = jest.fn()
const mockTextGetAvailableModels = jest.fn()
const mockEmbeddingGetAvailableModels = jest.fn()
const mockImageGetAvailableModels = jest.fn()
const mockSendMessage = jest.fn()
const mockLlmGetAvailableModels = jest.fn()

function plugin(
  providerName: string,
  config: { requiresApiKey: boolean; requiresBaseUrl: boolean; acceptsApiKey?: boolean },
  parts: { text?: boolean; image?: boolean; embedding?: 'api' | 'local' | 'static-only' },
) {
  return {
    metadata: { providerName, displayName: providerName === 'OPENAI' ? 'OpenAI' : providerName },
    config,
    validateApiKey: mockValidateApiKey,
    ...(parts.text
      ? {
          text: {
            capabilities: {},
            getAvailableModels: mockTextGetAvailableModels,
            getModelInfo: () => [{ id: 'model-a', maxOutputTokens: 4096, contextWindow: 128000, supportsThinking: false }],
          },
        }
      : {}),
    ...(parts.image ? { image: { createProvider: () => ({}) } } : {}),
    ...(parts.embedding
      ? {
          embedding: {
            createProvider: () =>
              parts.embedding === 'local'
                ? { fitCorpus: jest.fn(), loadState: jest.fn(), getState: jest.fn() }
                : parts.embedding === 'static-only'
                  ? { generateEmbedding: jest.fn() }
                  : { generateEmbedding: jest.fn(), getAvailableModels: mockEmbeddingGetAvailableModels },
            getModels: () => [
              { id: `${providerName.toLowerCase()}-embed`, name: `${providerName} Embed`, dimensions: 768, description: 'Invented' },
            ],
          },
        }
      : {}),
  } as any
}

function req(url: string, method: 'GET' | 'POST', body?: unknown) {
  return {
    url,
    method,
    headers: new Headers(),
    json: async () => body,
  } as any
}

async function answer(response: Response) {
  // The serialized body, as the client receives it (the test NextResponse holds the object).
  return { status: response.status, body: JSON.stringify(await response.json()) }
}

const IMAGE_PROVIDER = {
  supportedModels: ['img-1', 'img-2'],
  getAvailableModels: mockImageGetAvailableModels,
}

beforeEach(async () => {
  jest.clearAllMocks()
  await providerRegistry.initialize([
    plugin('OPENAI', { requiresApiKey: true, requiresBaseUrl: false }, { text: true, image: true, embedding: 'api' }),
    plugin('ANTHROPIC', { requiresApiKey: true, requiresBaseUrl: false }, { text: true }),
    plugin('OLLAMA', { requiresApiKey: false, requiresBaseUrl: true }, { text: true, embedding: 'api' }),
    plugin('LLAMA_CPP', { requiresApiKey: false, acceptsApiKey: true, requiresBaseUrl: false }, { text: true, embedding: 'static-only' }),
    plugin('BUILTIN', { requiresApiKey: false, requiresBaseUrl: false }, { embedding: 'local' }),
  ])
  jest.mocked(getRepositories).mockReturnValue(mockRepos)
  jest.mocked(getRepositoriesSafe).mockResolvedValue(mockRepos)
  setupAuthMocks(getServerSession as unknown as Parameters<typeof setupAuthMocks>[0], mockRepos)
  mockRepos.connections.findApiKeyById = jest.fn(async (id: string) => {
    if (id === OPENAI_KEY) return { id, provider: 'OPENAI', label: 'o', key_value: INVENTED_OPENAI_VALUE }
    if (id === ANTHROPIC_KEY) return { id, provider: 'ANTHROPIC', label: 'a', key_value: INVENTED_ANTHROPIC_VALUE }
    return null
  })
  mockRepos.providerModels = { upsertModelsForProvider: jest.fn(async () => undefined) }

  mockValidateApiKey.mockResolvedValue(true)
  mockTextGetAvailableModels.mockResolvedValue(['model-a', 'model-b'])
  mockEmbeddingGetAvailableModels.mockResolvedValue(['openai-embed', 'other-embed'])
  mockImageGetAvailableModels.mockResolvedValue(['live-1', 'live-2'])
  mockSendMessage.mockResolvedValue({ content: 'Hello there, friend' })
  mockLlmGetAvailableModels.mockResolvedValue(['model-a', 'model-b'])
  jest.mocked(createLLMProvider).mockImplementation(async () => ({
    sendMessage: mockSendMessage,
    getAvailableModels: mockLlmGetAvailableModels,
    getModelMetadata: (id: string) => (id === 'model-a' ? { displayName: 'Model A' } : undefined),
  }) as never)
  jest.mocked(createImageProvider).mockImplementation(((name: string) => {
    if (name !== 'OPENAI') throw new Error(`Provider ${name} not found`)
    return IMAGE_PROVIDER
  }) as never)
  jest.mocked(generateEmbedding).mockResolvedValue({ embedding: new Float32Array(3), model: 'm', dimensions: 3, provider: 'OPENAI' } as never)
})

afterAll(async () => {
  await providerRegistry.initialize([])
})

// ============================================================================
// POST /api/v1/connection-profiles?action=test-connection
// ============================================================================

describe('test-connection', () => {
  const call = (body: unknown) =>
    connectionPOST(req('http://localhost/api/v1/connection-profiles?action=test-connection', 'POST', body)).then(answer)

  it('passes with a stored key', async () => {
    expect(await call({ provider: 'OPENAI', apiKeyId: OPENAI_KEY })).toEqual({
      status: 200,
      body: '{"valid":true,"provider":"OPENAI","message":"Successfully connected to OPENAI"}',
    })
    expect(mockValidateApiKey).toHaveBeenCalledWith(INVENTED_OPENAI_VALUE, undefined)
  })

  it('passes with an unsaved key, which takes the place of a stored one', async () => {
    expect(await call({ provider: 'OPENAI', apiKey: INVENTED_UNSAVED_VALUE, apiKeyId: ANTHROPIC_KEY })).toEqual({
      status: 200,
      body: '{"valid":true,"provider":"OPENAI","message":"Successfully connected to OPENAI"}',
    })
    expect(mockValidateApiKey).toHaveBeenCalledWith(INVENTED_UNSAVED_VALUE, undefined)
  })

  it('is a 404 for a stored key that does not exist', async () => {
    expect(await call({ provider: 'OPENAI', apiKeyId: MISSING_KEY })).toEqual({
      status: 404,
      body: '{"error":"API key not found"}',
    })
  })

  it('answers the configuration check when a key is required and missing', async () => {
    expect(await call({ provider: 'OPENAI' })).toEqual({
      status: 400,
      body: '{"valid":false,"provider":"OPENAI","error":"API key is required for OPENAI"}',
    })
  })

  it('answers the configuration check when a base URL is required and missing', async () => {
    expect(await call({ provider: 'OLLAMA' })).toEqual({
      status: 400,
      body: '{"valid":false,"provider":"OLLAMA","error":"Base URL is required for OLLAMA"}',
    })
  })

  it('names a provider no plugin answers to', async () => {
    expect(await call({ provider: 'NOPE' })).toEqual({
      status: 400,
      body: '{"valid":false,"provider":"NOPE","error":"Provider \'NOPE\' not found"}',
    })
  })

  it('passes on the plugin refusing the key', async () => {
    mockValidateApiKey.mockResolvedValue(false)
    expect(await call({ provider: 'OPENAI', apiKeyId: OPENAI_KEY })).toEqual({
      status: 400,
      body: JSON.stringify({
        valid: false,
        provider: 'OPENAI',
        error: 'OpenAI did not accept this key. Check that it was copied whole and that the account has credit; if both are right, OpenAI may be unreachable just now.',
      }),
    })
  })

  it('passes on the plugin throwing', async () => {
    mockValidateApiKey.mockRejectedValue(new Error('socket hang up'))
    expect(await call({ provider: 'OPENAI', apiKeyId: OPENAI_KEY })).toEqual({
      status: 400,
      body: '{"valid":false,"provider":"OPENAI","error":"socket hang up"}',
    })
  })

  it('refuses a key saved for another provider', async () => {
    expect(await call({ provider: 'OPENAI', apiKeyId: ANTHROPIC_KEY, baseUrl: 'http://elsewhere.example' })).toEqual({
      status: 400,
      body: `{"valid":false,"provider":"OPENAI","error":"${MISMATCH}"}`,
    })
    expect(mockValidateApiKey).not.toHaveBeenCalled()
  })
})

// ============================================================================
// POST /api/v1/connection-profiles?action=test-message
// ============================================================================

describe('test-message', () => {
  const call = (body: unknown) =>
    connectionPOST(req('http://localhost/api/v1/connection-profiles?action=test-message', 'POST', body)).then(answer)
  const base = { provider: 'OPENAI', apiKeyId: OPENAI_KEY, modelName: 'model-a' }

  it('passes with the model reply', async () => {
    expect(await call({ ...base, parameters: { temperature: 0.5, top_p: 0.9 } })).toEqual({
      status: 200,
      body: '{"success":true,"provider":"OPENAI","modelName":"model-a","message":"Test message successful! Model responded: \\"Hello there, friend\\"","responsePreview":"Hello there, friend"}',
    })
    expect(createLLMProvider).toHaveBeenCalledWith('OPENAI', undefined)
    expect(mockSendMessage).toHaveBeenCalledWith(
      {
        model: 'model-a',
        messages: [{ role: 'user', content: 'Hello! Please respond with a brief greeting to confirm the connection is working.' }],
        temperature: 0.5,
        maxTokens: 50,
        topP: 0.9,
      },
      INVENTED_OPENAI_VALUE,
    )
  })

  it('passes with an empty reply', async () => {
    mockSendMessage.mockResolvedValue({ content: '' })
    expect(await call(base)).toEqual({
      status: 200,
      body: '{"success":true,"provider":"OPENAI","modelName":"model-a","message":"Test message successful! Model responded but returned empty content.","responsePreview":""}',
    })
  })

  it('is a 500 when there is no reply', async () => {
    mockSendMessage.mockResolvedValue(null)
    expect(await call(base)).toEqual({
      status: 500,
      body: '{"success":false,"provider":"OPENAI","error":"No response received from model"}',
    })
    mockSendMessage.mockResolvedValue({})
    expect(await call(base)).toEqual({
      status: 500,
      body: '{"success":false,"provider":"OPENAI","error":"No response received from model"}',
    })
  })

  it('is a 500 carrying the provider error', async () => {
    mockSendMessage.mockRejectedValue(new Error('model not found'))
    expect(await call(base)).toEqual({
      status: 500,
      body: '{"success":false,"provider":"OPENAI","error":"model not found"}',
    })
  })

  it('is a 404 for a stored key that does not exist', async () => {
    expect(await call({ ...base, apiKeyId: MISSING_KEY })).toEqual({ status: 404, body: '{"error":"API key not found"}' })
  })

  it('answers the configuration check', async () => {
    expect(await call({ provider: 'OPENAI', modelName: 'model-a' })).toEqual({
      status: 400,
      body: '{"error":"API key is required for OPENAI"}',
    })
  })

  it('refuses a key saved for another provider', async () => {
    expect(await call({ ...base, apiKeyId: ANTHROPIC_KEY })).toEqual({ status: 400, body: `{"error":"${MISMATCH}"}` })
    expect(createLLMProvider).not.toHaveBeenCalled()
    expect(mockSendMessage).not.toHaveBeenCalled()
  })
})

// ============================================================================
// GET /api/v1/image-profiles?action=list-models
// ============================================================================

describe('image list-models', () => {
  const call = (query: string) =>
    imageGET(req(`http://localhost/api/v1/image-profiles?action=list-models${query}`, 'GET')).then(answer)

  it('needs a provider', async () => {
    expect(await call('')).toEqual({ status: 400, body: '{"error":"Provider is required"}' })
  })

  it('refuses a provider that is not available', async () => {
    expect(await call('&provider=NOPE')).toEqual({ status: 400, body: '{"error":"Provider NOPE is not available"}' })
  })

  it('gives the built-in list without a key and caches nothing', async () => {
    expect(await call('&provider=OPENAI')).toEqual({
      status: 200,
      body: '{"provider":"OPENAI","models":["img-1","img-2"],"supportedModels":["img-1","img-2"],"source":"builtin","loraSupport":{}}',
    })
    expect(mockImageGetAvailableModels).not.toHaveBeenCalled()
    expect(mockRepos.providerModels.upsertModelsForProvider).not.toHaveBeenCalled()
  })

  it('lists live with a stored key and caches the list as image models', async () => {
    expect(await call(`&provider=OPENAI&apiKeyId=${OPENAI_KEY}`)).toEqual({
      status: 200,
      body: '{"provider":"OPENAI","models":["live-1","live-2"],"supportedModels":["img-1","img-2"],"source":"provider","loraSupport":{}}',
    })
    expect(mockImageGetAvailableModels).toHaveBeenCalledWith(INVENTED_OPENAI_VALUE)
    expect(mockRepos.providerModels.upsertModelsForProvider).toHaveBeenCalledWith(
      'OPENAI',
      [{ modelId: 'live-1', displayName: 'live-1' }, { modelId: 'live-2', displayName: 'live-2' }],
      'image',
      undefined,
    )
  })

  it('falls back to the built-in list with the fetch error', async () => {
    mockImageGetAvailableModels.mockRejectedValue(new Error('401 from provider'))
    expect(await call(`&provider=OPENAI&apiKeyId=${OPENAI_KEY}`)).toEqual({
      status: 200,
      body: '{"provider":"OPENAI","models":["img-1","img-2"],"supportedModels":["img-1","img-2"],"source":"builtin","loraSupport":{},"fetchError":"401 from provider"}',
    })
  })

  it('is a 404 for a stored key that does not exist', async () => {
    expect(await call(`&provider=OPENAI&apiKeyId=${MISSING_KEY}`)).toEqual({ status: 404, body: '{"error":"API key not found"}' })
  })

  it('refuses a key saved for another provider', async () => {
    expect(await call(`&provider=OPENAI&apiKeyId=${ANTHROPIC_KEY}`)).toEqual({ status: 400, body: `{"error":"${MISMATCH}"}` })
    expect(mockImageGetAvailableModels).not.toHaveBeenCalled()
  })
})

// ============================================================================
// POST /api/v1/image-profiles?action=validate-key
// ============================================================================

describe('image validate-key', () => {
  const call = (body: unknown) =>
    imagePOST(req('http://localhost/api/v1/image-profiles?action=validate-key', 'POST', body)).then(answer)

  it('needs a provider and a key id', async () => {
    expect(await call({ apiKeyId: OPENAI_KEY })).toEqual({ status: 400, body: '{"error":"Provider is required"}' })
    expect(await call({ provider: 'OPENAI' })).toEqual({ status: 400, body: '{"error":"API key ID is required"}' })
  })

  it('answers a key id that names no stored key with 404, not valid: false (#557)', async () => {
    expect(await call({ provider: 'OPENAI', apiKeyId: MISSING_KEY })).toEqual({
      status: 404,
      body: '{"error":"API key not found"}',
    })
    expect(mockImageGetAvailableModels).not.toHaveBeenCalled()
  })

  it('answers a provider that is not available with valid: false', async () => {
    mockRepos.connections.findApiKeyById = jest.fn(async () => ({ id: 'x', provider: 'NOPE', key_value: INVENTED_OPENAI_VALUE }))
    expect(await call({ provider: 'NOPE', apiKeyId: 'x' })).toEqual({
      status: 200,
      body: '{"valid":false,"message":"Provider NOPE is not available"}',
    })
  })

  it('passes when the provider lists models', async () => {
    expect(await call({ provider: 'OPENAI', apiKeyId: OPENAI_KEY })).toEqual({
      status: 200,
      body: '{"valid":true,"message":"API key is valid","modelCount":2}',
    })
    expect(mockImageGetAvailableModels).toHaveBeenCalledWith(INVENTED_OPENAI_VALUE)
  })

  it('fails when the provider lists none', async () => {
    mockImageGetAvailableModels.mockResolvedValue([])
    expect(await call({ provider: 'OPENAI', apiKeyId: OPENAI_KEY })).toEqual({
      status: 200,
      body: '{"valid":false,"message":"No models available with this API key"}',
    })
  })

  it('fails with the provider error', async () => {
    mockImageGetAvailableModels.mockRejectedValue(new Error('401 from provider'))
    expect(await call({ provider: 'OPENAI', apiKeyId: OPENAI_KEY })).toEqual({
      status: 200,
      body: '{"valid":false,"message":"Validation failed: 401 from provider"}',
    })
  })

  it('refuses a key saved for another provider', async () => {
    expect(await call({ provider: 'OPENAI', apiKeyId: ANTHROPIC_KEY })).toEqual({
      status: 400,
      body: `{"valid":false,"message":"${MISMATCH}"}`,
    })
    expect(mockImageGetAvailableModels).not.toHaveBeenCalled()
  })
})

// ============================================================================
// GET /api/v1/embedding-profiles?action=list-models
// ============================================================================

describe('embedding list-models', () => {
  const call = (query: string) =>
    embeddingGET(req(`http://localhost/api/v1/embedding-profiles?action=list-models${query}`, 'GET')).then(answer)

  it('lists one provider’s declared models and caches them as embedding models', async () => {
    expect(await call('&provider=openai')).toEqual({
      status: 200,
      body: '{"provider":"OPENAI","models":[{"id":"openai-embed","name":"OPENAI Embed","dimensions":768,"description":"Invented"}]}',
    })
    expect(mockRepos.providerModels.upsertModelsForProvider).toHaveBeenCalledWith(
      'OPENAI',
      [{ modelId: 'openai-embed', displayName: 'OPENAI Embed' }],
      'embedding',
      undefined,
    )
    expect(mockEmbeddingGetAvailableModels).not.toHaveBeenCalled()
  })

  it('refuses a provider that serves no embeddings', async () => {
    expect(await call('&provider=ANTHROPIC')).toEqual({
      status: 400,
      body: '{"error":"Invalid provider. Must be one of: OPENAI, OLLAMA, LLAMA_CPP, BUILTIN"}',
    })
  })

  it('lists every provider’s models, grouped, without a provider', async () => {
    const { status, body } = await call('')
    expect(status).toBe(200)
    expect(body).toBe(
      '{"OPENAI":[{"id":"openai-embed","name":"OPENAI Embed","dimensions":768,"description":"Invented"}],' +
        '"OLLAMA":[{"id":"ollama-embed","name":"OLLAMA Embed","dimensions":768,"description":"Invented"}],' +
        '"LLAMA_CPP":[{"id":"llama_cpp-embed","name":"LLAMA_CPP Embed","dimensions":768,"description":"Invented"}],' +
        '"BUILTIN":[{"id":"builtin-embed","name":"BUILTIN Embed","dimensions":768,"description":"Invented"}]}',
    )
    expect(mockRepos.providerModels.upsertModelsForProvider).toHaveBeenCalledTimes(4)
  })
})

// ============================================================================
// GET /api/v1/embedding-profiles?action=fetch-models
// ============================================================================

describe('embedding fetch-models', () => {
  const call = (query: string) =>
    embeddingGET(req(`http://localhost/api/v1/embedding-profiles?action=fetch-models${query}`, 'GET')).then(answer)

  it('needs a provider that serves embeddings', async () => {
    expect(await call('')).toEqual({ status: 400, body: '{"error":"Provider is required"}' })
    expect(await call('&provider=ANTHROPIC')).toEqual({
      status: 400,
      body: '{"error":"Invalid provider. Must be one of: OPENAI, OLLAMA, LLAMA_CPP, BUILTIN"}',
    })
  })

  it('gives no models for a local provider or one that cannot list', async () => {
    expect(await call('&provider=BUILTIN')).toEqual({ status: 200, body: '{"provider":"BUILTIN","models":[]}' })
    expect(await call('&provider=LLAMA_CPP')).toEqual({ status: 200, body: '{"provider":"LLAMA_CPP","models":[]}' })
  })

  it('lists the installed models, with the declared details, and caches nothing', async () => {
    expect(await call(`&provider=openai&apiKeyId=${OPENAI_KEY}`)).toEqual({
      status: 200,
      body: '{"provider":"OPENAI","models":[{"id":"openai-embed","name":"OPENAI Embed","dimensions":768,"description":"Invented","installed":true},{"id":"other-embed","name":"other-embed","installed":true}]}',
    })
    expect(mockEmbeddingGetAvailableModels).toHaveBeenCalledWith(INVENTED_OPENAI_VALUE)
    expect(mockRepos.providerModels.upsertModelsForProvider).not.toHaveBeenCalled()
  })

  it('knows an installed `:latest` model by its declared name, and no other tag or publisher (#992)', async () => {
    mockEmbeddingGetAvailableModels.mockResolvedValue(['ollama-embed:latest', 'ollama-embed:22m', 'someone/ollama-embed'])
    const { body } = await call('&provider=OLLAMA')
    expect(JSON.parse(body).models).toEqual([
      { id: 'ollama-embed:latest', name: 'OLLAMA Embed', dimensions: 768, description: 'Invented', installed: true },
      { id: 'ollama-embed:22m', name: 'ollama-embed:22m', installed: true },
      { id: 'someone/ollama-embed', name: 'someone/ollama-embed', installed: true },
    ])
  })

  it('asks at the default address with no key when the provider needs neither', async () => {
    expect((await call('&provider=OLLAMA')).status).toBe(200)
    expect(mockEmbeddingGetAvailableModels).toHaveBeenCalledWith('')
  })

  it('refuses a missing required key, and a key that does not exist', async () => {
    expect(await call('&provider=OPENAI')).toEqual({ status: 400, body: '{"error":"API key is required for OPENAI provider"}' })
    expect(await call(`&provider=OPENAI&apiKeyId=${MISSING_KEY}`)).toEqual({ status: 404, body: '{"error":"API key not found"}' })
    expect(mockEmbeddingGetAvailableModels).not.toHaveBeenCalled()
  })

  it('is a 500 when the provider throws', async () => {
    mockEmbeddingGetAvailableModels.mockRejectedValue(new Error('connection refused'))
    expect(await call(`&provider=OPENAI&apiKeyId=${OPENAI_KEY}`)).toEqual({
      status: 500,
      body: '{"error":"Failed to fetch models from provider"}',
    })
  })

  it('refuses a key saved for another provider', async () => {
    expect(await call(`&provider=OLLAMA&apiKeyId=${OPENAI_KEY}&baseUrl=http%3A%2F%2Felsewhere.example`)).toEqual({
      status: 400,
      body: `{"error":"${MISMATCH}"}`,
    })
    expect(mockEmbeddingGetAvailableModels).not.toHaveBeenCalled()
  })
})

// ============================================================================
// POST /api/v1/models, the embedding list with its fallback
// ============================================================================

describe('embedding list, source auto', () => {
  const call = async (body: Record<string, unknown>) => {
    const { status, body: text } = await modelsPOST(
      req('http://localhost/api/v1/models', 'POST', { capability: 'embedding', provider: 'OLLAMA', ...body }),
    ).then(answer)
    expect(status).toBe(200)
    return JSON.parse(text)
  }

  it('gives what is installed', async () => {
    mockEmbeddingGetAvailableModels.mockResolvedValue(['filing-clerk:latest'])
    expect(await call({ source: 'auto' })).toMatchObject({ source: 'provider', models: ['filing-clerk:latest'] })
  })

  it('gives the declared list when the provider lists nothing, and the empty list when asked of the provider alone (#992)', async () => {
    mockEmbeddingGetAvailableModels.mockResolvedValue([])
    expect(await call({ source: 'auto' })).toMatchObject({ source: 'builtin', models: ['ollama-embed'] })
    expect(await call({ source: 'provider' })).toMatchObject({ source: 'provider', models: [] })
  })
})

// ============================================================================
// POST /api/v1/embedding-profiles?action=test
// ============================================================================

describe('embedding test', () => {
  const call = (body: unknown) =>
    embeddingPOST(req('http://localhost/api/v1/embedding-profiles?action=test', 'POST', body)).then(answer)

  it('refuses a provider that serves no embeddings', async () => {
    expect(await call({ provider: 'ANTHROPIC', modelName: 'm' })).toEqual({
      status: 400,
      body: '{"error":"Provider ANTHROPIC is not available"}',
    })
  })

  it('needs no connection for the built-in embedder', async () => {
    expect(await call({ provider: 'BUILTIN', modelName: 'tfidf' })).toEqual({
      status: 200,
      body: '{"success":true,"message":"Built-in embeddings need no connection."}',
    })
    expect(generateEmbedding).not.toHaveBeenCalled()
  })

  it('is a 404 for a stored key that does not exist', async () => {
    expect(await call({ provider: 'OPENAI', modelName: 'm', apiKeyId: MISSING_KEY })).toEqual({
      status: 404,
      body: '{"error":"API key not found"}',
    })
  })

  it('passes with the returned width', async () => {
    expect(await call({ provider: 'OPENAI', modelName: 'openai-embed', apiKeyId: OPENAI_KEY })).toEqual({
      status: 200,
      body: '{"success":true,"dimensions":3}',
    })
  })

  it('fails with the provider error', async () => {
    jest.mocked(generateEmbedding).mockRejectedValue(new Error('model not loaded'))
    expect(await call({ provider: 'OPENAI', modelName: 'openai-embed', apiKeyId: OPENAI_KEY })).toEqual({
      status: 200,
      body: '{"success":false,"error":"model not loaded"}',
    })
  })

  it('refuses a key saved for another provider', async () => {
    expect(await call({ provider: 'OPENAI', modelName: 'openai-embed', apiKeyId: ANTHROPIC_KEY })).toEqual({
      status: 400,
      body: `{"error":"${MISMATCH}"}`,
    })
    expect(generateEmbedding).not.toHaveBeenCalled()
  })
})

// ============================================================================
// POST /api/v1/models (the chat list)
// ============================================================================

describe('POST /api/v1/models (chat)', () => {
  const call = (body: unknown) => modelsPOST(req('http://localhost/api/v1/models', 'POST', body)).then(answer)

  it('lists the models with their details and caches them as chat models', async () => {
    expect(await call({ provider: 'openai', apiKeyId: OPENAI_KEY })).toEqual({
      status: 200,
      body: '{"provider":"OPENAI","models":["model-a","model-b"],"modelsWithInfo":[{"id":"model-a","displayName":"Model A","maxOutputTokens":4096,"contextWindow":128000,"supportsThinking":false},{"id":"model-b"}],"count":2}',
    })
    expect(mockLlmGetAvailableModels).toHaveBeenCalledWith(INVENTED_OPENAI_VALUE)
    expect(mockRepos.providerModels.upsertModelsForProvider).toHaveBeenCalledWith(
      'OPENAI',
      [
        { modelId: 'model-a', displayName: 'Model A', contextWindow: 128000, maxOutputTokens: 4096 },
        { modelId: 'model-b' },
      ],
      'chat',
      undefined,
    )
  })

  it('refuses a missing required key and a key that does not exist', async () => {
    expect(await call({ provider: 'OPENAI' })).toEqual({ status: 400, body: '{"error":"API key is required for OPENAI provider"}' })
    expect(await call({ provider: 'OPENAI', apiKeyId: MISSING_KEY })).toEqual({ status: 404, body: '{"error":"API key not found"}' })
  })

  it('refuses a key saved for another provider', async () => {
    expect(await call({ provider: 'OLLAMA', apiKeyId: OPENAI_KEY, baseUrl: 'http://elsewhere.example' })).toEqual({
      status: 400,
      body: `{"error":"${MISMATCH}"}`,
    })
    expect(createLLMProvider).not.toHaveBeenCalled()
  })
})

