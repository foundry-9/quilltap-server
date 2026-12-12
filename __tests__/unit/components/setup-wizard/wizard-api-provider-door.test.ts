/**
 * The setup wizard lists models and probes providers through the provider
 * door's requests (`lib/hooks/use-provider-models.ts`), and its helpers keep
 * the answers they have always given the steps: `{ valid, error }`,
 * `{ success, message, error }`, a list, or a thrown sentence.
 *
 * Every key string is invented.
 */

import {
  fetchEmbeddingModels,
  fetchImageModels,
  fetchModels,
  testConnection,
  testEmbedding,
  testMessage,
} from '@/components/setup-wizard/wizard-api'

const fetchMock = global.fetch as jest.Mock

function answer(status: number, body: unknown) {
  return { ok: status < 400, status, statusText: '', json: async () => body }
}

function sent(): { url: string; body: Record<string, unknown> } {
  const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit]
  return { url, body: JSON.parse(String(init.body)) }
}

beforeEach(() => {
  fetchMock.mockReset()
})

describe('wizard-api over the provider door', () => {
  it('tests an unsaved key with the chat probe and reports the provider’s answer', async () => {
    fetchMock.mockResolvedValue(answer(200, { ok: true, capability: 'chat', provider: 'OPENAI', message: 'Successfully connected to OPENAI' }))
    await expect(testConnection({ provider: 'OPENAI', apiKey: 'invented-unsaved-value' })).resolves.toEqual({ valid: true, error: undefined })
    expect(sent()).toEqual({
      url: '/api/v1/models?action=probe',
      body: { capability: 'chat', provider: 'OPENAI', apiKey: 'invented-unsaved-value' },
    })

    fetchMock.mockResolvedValue(answer(200, { ok: false, capability: 'chat', provider: 'OPENAI', error: 'OpenAI did not accept this key.' }))
    await expect(testConnection({ provider: 'OPENAI', apiKey: 'invented-unsaved-value' })).resolves.toEqual({
      valid: false,
      error: 'OpenAI did not accept this key.',
    })

    fetchMock.mockResolvedValue(answer(404, { error: 'API key not found' }))
    await expect(testConnection({ provider: 'OPENAI', apiKeyId: 'k1' })).resolves.toEqual({ valid: false, error: 'API key not found' })
  })

  it('sends a test message with the model and a 50-token cap', async () => {
    fetchMock.mockResolvedValue(answer(200, { ok: true, capability: 'chat', provider: 'OPENAI', message: 'Test message successful!' }))
    await expect(testMessage({ provider: 'OPENAI', apiKeyId: 'k1', modelName: 'model-a' })).resolves.toEqual({
      success: true,
      message: 'Test message successful!',
      error: undefined,
    })
    expect(sent().body).toEqual({ capability: 'chat', provider: 'OPENAI', apiKeyId: 'k1', modelName: 'model-a', parameters: { max_tokens: 50 } })

    fetchMock.mockResolvedValue(answer(400, { error: 'API key provider does not match the requested provider' }))
    await expect(testMessage({ provider: 'OPENAI', apiKeyId: 'k2', modelName: 'model-a' })).resolves.toEqual({
      success: false,
      error: 'API key provider does not match the requested provider',
    })
  })

  it('tests an embedding profile with the embedding probe', async () => {
    fetchMock.mockResolvedValue(answer(200, { ok: false, capability: 'embedding', provider: 'OPENAI', error: 'model not loaded' }))
    await expect(testEmbedding({ provider: 'OPENAI', apiKeyId: 'k1', modelName: 'e', dimensions: 256 })).resolves.toEqual({
      success: false,
      error: 'model not loaded',
    })
    expect(sent().body).toEqual({ capability: 'embedding', provider: 'OPENAI', apiKeyId: 'k1', modelName: 'e', dimensions: 256 })
  })

  it('lists models for each capability', async () => {
    fetchMock.mockResolvedValue(answer(200, { provider: 'OPENAI', models: ['a', 'b'], modelsWithInfo: [], count: 2 }))
    await expect(fetchModels('OPENAI', 'k1')).resolves.toEqual(['a', 'b'])
    expect(sent()).toEqual({ url: '/api/v1/models', body: { capability: 'chat', provider: 'OPENAI', apiKeyId: 'k1' } })

    fetchMock.mockResolvedValue(answer(200, { provider: 'OPENAI', models: ['e'], modelsWithInfo: [{ id: 'e', name: 'E' }], count: 1, source: 'builtin' }))
    await expect(fetchEmbeddingModels('OPENAI')).resolves.toEqual([{ id: 'e', name: 'E' }])
    expect(sent().body).toEqual({ capability: 'embedding', provider: 'OPENAI', source: 'builtin' })

    fetchMock.mockResolvedValue(answer(200, { provider: 'OPENAI', models: ['img'], modelsWithInfo: [], count: 1, source: 'provider' }))
    await expect(fetchImageModels('OPENAI', 'k1')).resolves.toEqual(['img'])
    expect(sent().body).toEqual({ capability: 'image', provider: 'OPENAI', apiKeyId: 'k1' })
  })

  it('throws the server’s sentence for a refused chat list', async () => {
    fetchMock.mockResolvedValue(answer(400, { error: 'API key is required for OPENAI provider' }))
    await expect(fetchModels('OPENAI')).rejects.toThrow('API key is required for OPENAI provider')
  })
})
