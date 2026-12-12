/**
 * llama.cpp model management — the router's download / load / unload / delete
 * calls, and reading what the server holds.
 *
 * Every response here is one a running llama-server router (build b12774)
 * returned while a 292 MB model was downloaded, paused, resumed, loaded,
 * unloaded and deleted.
 *
 * Asserted:
 *   - a single-model server is reported as not manageable, with the reason,
 *     and every action on it is refused before anything is sent
 *   - the cache listing is read into the host's shape, status by status
 *   - download progress, which only the event stream carries, is added up
 *     across a model's files and attached to the model that is downloading
 *   - each action hits the right route with the right body, key included
 *   - a download name that is not `user/model[:quant]` never leaves the client
 *   - the server's own sentence comes back when it refuses
 */

import {
  modelManagement,
  sampleDownloadProgress,
  sumDownloadProgress,
  toManagedModel,
} from '@/plugins/dist/qtap-plugin-llamacpp/model-management'

const { plugin } = require('../../../plugins/dist/qtap-plugin-llamacpp/index.js')

const BASE = 'http://localhost:9931'
const MODEL = 'ggml-org/gemma-3-270m-GGUF:Q8_0'
const FILE_URL = 'https://huggingface.co/ggml-org/gemma-3-270m-GGUF/resolve/360e/gemma-3-270m-Q8_0.gguf'

const ROUTER_PROPS = { role: 'router', max_instances: 4, models_autoload: true, default_generation_settings: { params: null, n_ctx: 0 } }
const SINGLE_PROPS = { model_alias: 'qwen3.5-9b', default_generation_settings: { n_ctx: 8192 } }

const entry = (status: string, extra: Record<string, unknown> = {}) => ({
  id: MODEL,
  aliases: [],
  object: 'model',
  owned_by: 'llamacpp',
  status: { value: status, args: ['llama-server'] },
  architecture: { input_modalities: ['text'], output_modalities: ['text'] },
  source: 'cache',
  can_remove: true,
  context_length: 32768,
  sidecars: [],
  ...extra,
})

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  }
}

/** An event stream that sends `events` and then stays open until aborted. */
function sseResponse(events: object[], signal?: AbortSignal) {
  const bytes = new TextEncoder().encode(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''))
  let sent = false
  return {
    ok: true,
    status: 200,
    body: {
      getReader: () => ({
        read: () =>
          sent
            ? new Promise((_resolve, reject) => {
                signal?.addEventListener('abort', () => reject(new Error('aborted')))
              })
            : ((sent = true), Promise.resolve({ done: false, value: bytes })),
      }),
    },
  }
}

describe('llama.cpp model management', () => {
  const originalFetch = global.fetch
  let fetchMock: jest.Mock
  /** What each route answers; a test overrides the ones it cares about. */
  let routes: Record<string, (init: any) => unknown>

  beforeEach(() => {
    routes = {
      'GET /props': () => jsonResponse(ROUTER_PROPS),
      'GET /models': () => jsonResponse({ data: [entry('unloaded')], object: 'list' }),
      'GET /models/sse': (init) => sseResponse([], init?.signal),
      'POST /models': () => jsonResponse({ success: true }),
      'POST /models/load': () => jsonResponse({ success: true }),
      'POST /models/unload': () => jsonResponse({ success: true }),
      'DELETE /models': () => jsonResponse({ success: true }),
    }
    fetchMock = jest.fn(async (url: string, init?: any) => {
      const path = new URL(url).pathname
      const handler = routes[`${init?.method ?? 'GET'} ${path}`]
      if (!handler) throw new Error(`unexpected ${init?.method ?? 'GET'} ${path}`)
      return handler(init)
    })
    global.fetch = fetchMock as unknown as typeof fetch
  })

  afterEach(() => {
    global.fetch = originalFetch
  })

  const calls = (method: string, path: string) =>
    (fetchMock.mock.calls as any[]).filter(([url, init]) => (init?.method ?? 'GET') === method && new URL(url).pathname === path)

  it('is carried by the plugin under the name the host looks for', () => {
    expect(plugin.text.modelManagement).toBeDefined()
    for (const name of ['describe', 'load', 'unload', 'download', 'remove']) {
      expect(typeof plugin.text.modelManagement[name]).toBe('function')
    }
  })

  describe('a single-model server', () => {
    beforeEach(() => {
      routes['GET /props'] = () => jsonResponse(SINGLE_PROPS)
    })

    it('is described as having nothing to manage, with the reason', async () => {
      const state = await modelManagement.describe('', BASE)
      expect(state.manageable).toBe(false)
      expect(state.reason).toMatch(/started with one model/)
      expect(state.models).toEqual([])
      expect(calls('GET', '/models')).toHaveLength(0)
    })

    it.each(['load', 'unload', 'download', 'remove'] as const)('refuses to %s before sending anything', async (action) => {
      await expect(modelManagement[action]('', BASE, MODEL)).rejects.toThrow(/router mode/)
      expect(fetchMock).toHaveBeenCalledTimes(1) // the /props check alone
    })
  })

  describe('reading the cache', () => {
    it.each([
      ['unloaded', 'unloaded'],
      ['loaded', 'loaded'],
      ['loading', 'loading'],
      ['downloading', 'downloading'],
      ['incomplete', 'incomplete'],
      ['sleeping', 'sleeping'],
      ['something-new', 'unknown'],
    ])('reads status %s as %s', (given, expected) => {
      expect(toManagedModel(entry(given))?.status).toBe(expected)
    })

    it('reads size only when the server states it, and images from the modalities', () => {
      expect(toManagedModel(entry('unloaded'))).toEqual({
        id: MODEL,
        status: 'unloaded',
        canRemove: true,
        contextLength: 32768,
        supportsImages: false,
      })
      const loaded = toManagedModel(
        entry('loaded', { meta: { size: 285018624 }, architecture: { input_modalities: ['text', 'image'] }, can_remove: false })
      )
      expect(loaded).toMatchObject({ sizeBytes: 285018624, supportsImages: true, canRemove: false })
      expect(toManagedModel({})).toBeNull()
    })

    it('describes a router with its limits, and accepts a /v1 address', async () => {
      const state = await modelManagement.describe('sekrit', `${BASE}/v1`)
      expect(state).toEqual({
        manageable: true,
        maxLoaded: 4,
        autoload: true,
        models: [{ id: MODEL, status: 'unloaded', canRemove: true, contextLength: 32768, supportsImages: false }],
      })
      expect(calls('GET', '/models')[0][0]).toBe(`${BASE}/models`)
      expect(calls('GET', '/models')[0][1].headers.Authorization).toBe('Bearer sekrit')
      // Nothing is downloading, so the event stream is never opened.
      expect(calls('GET', '/models/sse')).toHaveLength(0)
    })
  })

  describe('download progress', () => {
    it('adds up the files of one model', () => {
      expect(sumDownloadProgress({ a: { done: 100, total: 1000 }, b: { done: 50, total: 500 } })).toEqual({ doneBytes: 150, totalBytes: 1500 })
      expect(sumDownloadProgress({ a: { done: 0, total: 0 } })).toBeNull()
      expect(sumDownloadProgress(undefined)).toBeNull()
    })

    it('attaches the latest progress to the model that is downloading', async () => {
      const name = 'ggml-org/gemma-3-270m-GGUF'
      routes['GET /models'] = () => jsonResponse({ data: [entry('downloading', { id: name })] })
      routes['GET /models/sse'] = (init) =>
        sseResponse(
          [
            { model: name, event: 'model_status', data: { status: 'downloading' } },
            { model: 'someone/else', event: 'download_progress', data: { progress: { x: { done: 1, total: 2 } } } },
            { model: name, event: 'download_progress', data: { progress: { [FILE_URL]: { done: 8556809, total: 291543744 } } } },
          ],
          init?.signal
        )
      const state = await modelManagement.describe('', BASE)
      expect(state.models[0]).toMatchObject({
        id: name,
        status: 'downloading',
        download: { doneBytes: 8556809, totalBytes: 291543744 },
      })
    })

    it('gives up quietly when the stream says nothing in time', async () => {
      const heard = await sampleDownloadProgress(BASE, '', ['a/b'], 30)
      expect(heard.size).toBe(0)
    })

    it('gives up quietly when the stream cannot be opened', async () => {
      routes['GET /models/sse'] = () => {
        throw new Error('fetch failed')
      }
      await expect(sampleDownloadProgress(BASE, '', ['a/b'], 30)).resolves.toEqual(new Map())
    })
  })

  describe('actions', () => {
    it('loads a model by name', async () => {
      await modelManagement.load('sekrit', BASE, MODEL)
      const [url, init] = calls('POST', '/models/load')[0]
      expect(url).toBe(`${BASE}/models/load`)
      expect(JSON.parse(init.body)).toEqual({ model: MODEL })
      expect(init.headers.Authorization).toBe('Bearer sekrit')
    })

    it('unloads a model by name', async () => {
      await modelManagement.unload('', BASE, MODEL)
      expect(JSON.parse(calls('POST', '/models/unload')[0][1].body)).toEqual({ model: MODEL })
    })

    it('asks for a download by Hugging Face name', async () => {
      await modelManagement.download('', BASE, '  ggml-org/gemma-3-4b-it-GGUF:Q4_K_M ')
      expect(JSON.parse(calls('POST', '/models')[0][1].body)).toEqual({ model: 'ggml-org/gemma-3-4b-it-GGUF:Q4_K_M' })
    })

    it.each(['justaword', 'https://huggingface.co/a/b', 'a/b/c', 'a b/c', ''])(
      'never sends a download for %p',
      async (name) => {
        await expect(modelManagement.download('', BASE, name)).rejects.toThrow()
        expect(fetchMock).not.toHaveBeenCalled()
      }
    )

    it('deletes a model, with its name escaped in the query', async () => {
      await modelManagement.remove('', BASE, MODEL)
      expect(calls('DELETE', '/models')[0][0]).toBe(`${BASE}/models?model=ggml-org%2Fgemma-3-270m-GGUF%3AQ8_0`)
    })

    it('hands back the server sentence when it refuses', async () => {
      routes['POST /models/load'] = () =>
        jsonResponse({ error: { code: 400, message: 'model is already running', type: 'invalid_request_error' } }, 400)
      await expect(modelManagement.load('', BASE, MODEL)).rejects.toThrow('llama.cpp API error: 400 model is already running')
    })
  })
})
