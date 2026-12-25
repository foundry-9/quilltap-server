/**
 * The browser's two requests of the provider door: a model list and a probe.
 */

import { ApiFetchError } from '@/lib/query/fetcher'
import { requestProviderModels, requestProviderProbe } from '@/lib/ui/provider-models'

const realFetch = global.fetch
const fetchMock = jest.fn()

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ ok: true }) })
  global.fetch = fetchMock as unknown as typeof fetch
})

afterAll(() => {
  global.fetch = realFetch
})

const sent = () => {
  const [url, init] = fetchMock.mock.calls[0]
  return { url, method: init.method, headers: init.headers, body: JSON.parse(init.body), signal: init.signal }
}
const JSON_HEADERS = { 'Content-Type': 'application/json' }

describe('requestProviderModels', () => {
  it('asks with the stored key, address and source', async () => {
    const signal = new AbortController().signal
    await expect(
      requestProviderModels('image', { provider: 'P', apiKeyId: 'k1', baseUrl: 'http://h', source: 'auto' }, signal),
    ).resolves.toEqual({ ok: true })
    expect(sent()).toEqual({
      url: '/api/v1/models',
      method: 'POST',
      headers: JSON_HEADERS,
      body: { capability: 'image', provider: 'P', apiKeyId: 'k1', baseUrl: 'http://h', source: 'auto' },
      signal,
    })
  })

  it('leaves out what is blank', async () => {
    await requestProviderModels('chat', { provider: 'P', apiKeyId: '', baseUrl: null })
    expect(sent().body).toEqual({ capability: 'chat', provider: 'P' })
  })

  it('throws on a refusal', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 400, statusText: 'Bad', json: async () => ({}) })
    await expect(requestProviderModels('chat', { provider: 'P' })).rejects.toBeInstanceOf(ApiFetchError)
  })
})

describe('requestProviderProbe', () => {
  it('sends everything it is given', async () => {
    const signal = new AbortController().signal
    await requestProviderProbe(
      'embedding',
      {
        provider: 'P',
        apiKeyId: 'k1',
        apiKey: 'test-key',
        baseUrl: 'http://h',
        modelName: 'm',
        parameters: { temperature: 1 } as never,
        dimensions: 256,
      },
      signal,
    )
    expect(sent()).toEqual({
      url: '/api/v1/models?action=probe',
      method: 'POST',
      headers: JSON_HEADERS,
      body: {
        capability: 'embedding',
        provider: 'P',
        apiKeyId: 'k1',
        apiKey: 'test-key',
        baseUrl: 'http://h',
        modelName: 'm',
        parameters: { temperature: 1 },
        dimensions: 256,
      },
      signal,
    })
  })

  it('leaves out what is blank', async () => {
    await requestProviderProbe('chat', {
      provider: 'P',
      apiKeyId: '',
      apiKey: '',
      baseUrl: '',
      modelName: '',
      dimensions: null,
    })
    expect(sent().body).toEqual({ capability: 'chat', provider: 'P' })
  })

  it('throws on a refusal', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 404, statusText: 'Gone', json: async () => ({}) })
    await expect(requestProviderProbe('chat', { provider: 'P' })).rejects.toMatchObject({ status: 404 })
  })
})
