/**
 * The window of an Ollama profile that states none is learned from its server
 * (#778): a Modelfile `num_ctx`, else the server's own default, read by
 * loading the model with no options (even when it is already loaded, whose
 * window may be another request's: #783), never
 * less than 8,192 and never more than the model's maximum. The budget
 * (`resolveContextWindow`) and the request (`fillOllamaNumCtx`, at the
 * provider door) read the same figure.
 *
 * The server is a stubbed `fetch`; nothing here touches a network.
 */

jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, jest.Mock> => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() })
  return { logger: makeLogger() }
})

jest.mock('@/lib/plugins/provider-registry', () => ({
  getStaticModelInfo: jest.fn(() => []),
  getProviderMetadata: jest.fn(() => null),
  getProvider: jest.fn(() => null),
  getDeclaredContextWindow: jest.fn(() => undefined),
  getCharsPerToken: jest.fn(() => 3.5),
}))

import {
  OLLAMA_UNSTATED_CONTEXT_WINDOW,
  OLLAMA_WINDOW_TTL_MS,
  clearOllamaWindowCache,
  ensureOllamaWindow,
  fillOllamaNumCtx,
  ollamaUnstatedWindow,
  peekLearnedOllamaWindow,
} from '@/lib/llm/ollama-window'
import { resolveContextWindow } from '@/lib/llm/model-context-data'
import { withOutputCeiling } from '@/lib/llm/output-ceiling'

const BASE = 'http://localhost:11434'
const MODEL = 'qwen3:9b'

/** A stand-in Ollama server. */
interface FakeServer {
  /** `num_ctx` in the Modelfile, if any. */
  modelfile?: number
  /** The model's own maximum context. */
  maximum?: number
  /** The window a load with no options gives (`OLLAMA_CONTEXT_LENGTH`). */
  serverDefault: number
  /** The window the model is loaded with now; null when it is not loaded. */
  loaded: number | null
  /** Whether `/api/ps` reports `context_length` (older servers do not). */
  reportsWindow?: boolean
  down?: boolean
  calls: string[]
}

function serve(server: FakeServer) {
  global.fetch = jest.fn(async (input: unknown, init?: { body?: string }) => {
    const path = new URL(String(input)).pathname
    server.calls.push(path)
    if (server.down) throw new Error('connect ECONNREFUSED')
    const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as never
    if (path === '/api/show') {
      return json({
        parameters: server.modelfile ? `temperature                    0.7\nnum_ctx                        ${server.modelfile}\nstop                           "<|im_end|>"` : 'temperature                    0.7',
        model_info: { 'general.architecture': 'qwen3', ...(server.maximum ? { 'qwen3.context_length': server.maximum } : {}) },
      })
    }
    if (path === '/api/ps') {
      return json({
        models: server.loaded === null
          ? []
          : [{ name: MODEL, model: MODEL, ...(server.reportsWindow === false ? {} : { context_length: server.loaded }) }],
      })
    }
    if (path === '/api/generate') {
      // A load with no options: the server applies its own default.
      expect(JSON.parse(init?.body ?? '{}')).toEqual({ model: MODEL, stream: false })
      server.loaded = server.serverDefault
      return json({ done: true, done_reason: 'load' })
    }
    throw new Error(`unexpected ${path}`)
  }) as never
}

const server = (over: Partial<FakeServer> = {}): FakeServer => ({ serverDefault: 4096, loaded: null, maximum: 131072, calls: [], ...over })

describe('the Ollama window learned from the server (#778)', () => {
  beforeEach(() => {
    clearOllamaWindowCache()
    jest.useRealTimers()
  })

  it('budgets a modest window until the server has been asked', () => {
    expect(ollamaUnstatedWindow(BASE, MODEL, 131072)).toBe(OLLAMA_UNSTATED_CONTEXT_WINDOW)
    expect(ollamaUnstatedWindow(BASE, MODEL, 4096)).toBe(4096)
    expect(resolveContextWindow('OLLAMA' as never, MODEL, { maxContext: null, baseUrl: BASE })).toBe(8192)
  })

  it('reads the server default, not the window an already-loaded model was given (#783)', async () => {
    // An earlier request under Max Context 8,192 loaded the model at 8,192;
    // the server's own default is 32,768.
    const fake = server({ loaded: 8192, serverDefault: 32768 })
    serve(fake)
    const learned = await ensureOllamaWindow(BASE, MODEL)
    expect(fake.calls).toEqual(['/api/show', '/api/generate', '/api/ps'])
    expect(learned).toMatchObject({ window: 32768, source: 'loaded', serverFigure: 32768 })
  })

  it('does not settle on the floor because another client loaded the model small (#783)', async () => {
    const fake = server({ loaded: 2048, serverDefault: 16384 })
    serve(fake)
    expect(await ensureOllamaWindow(BASE, MODEL)).toMatchObject({ window: 16384, source: 'loaded' })
  })

  it('keeps what it learned while the model stays loaded, whatever window it is loaded with', async () => {
    const fake = server({ serverDefault: 32768 })
    serve(fake)
    const now = Date.now()
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now)
    await ensureOllamaWindow(BASE, MODEL)
    // Another client reloads it at 4,096; that says nothing about the default.
    fake.loaded = 4096
    fake.calls.length = 0
    clock.mockReturnValue(now + OLLAMA_WINDOW_TTL_MS + 1)
    expect(await ensureOllamaWindow(BASE, MODEL)).toMatchObject({ window: 32768, source: 'loaded' })
    expect(fake.calls).toEqual(['/api/show', '/api/ps'])
    clock.mockRestore()
  })

  it('a look loads nothing and, with nothing learned, reports nothing even for a loaded model', async () => {
    const fake = server({ loaded: 8192, serverDefault: 32768 })
    serve(fake)
    expect(await ensureOllamaWindow(BASE, MODEL, { load: false })).toBeNull()
    expect(fake.calls).toEqual(['/api/show'])
    expect(peekLearnedOllamaWindow(BASE, MODEL)).toBeNull()
    // Once a request has learned it, a look reports it without loading.
    const now = Date.now()
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now)
    await ensureOllamaWindow(BASE, MODEL)
    fake.loaded = null
    fake.calls.length = 0
    clock.mockReturnValue(now + OLLAMA_WINDOW_TTL_MS + 1)
    expect(await ensureOllamaWindow(BASE, MODEL, { load: false })).toMatchObject({ window: 32768 })
    expect(fake.calls).toEqual(['/api/show', '/api/ps'])
    clock.mockRestore()
  })

  it('loads an unloaded model with the server defaults and reads what it got (the V4test case: 32,768)', async () => {
    const fake = server({ serverDefault: 32768 })
    serve(fake)
    const learned = await ensureOllamaWindow(BASE, MODEL)
    expect(fake.calls).toEqual(['/api/show', '/api/generate', '/api/ps'])
    expect(learned).toMatchObject({ window: 32768, source: 'loaded' })
    // The budget and the request now agree on it.
    expect(resolveContextWindow('OLLAMA' as never, MODEL, { maxContext: null, baseUrl: BASE })).toBe(32768)
    expect(await fillOllamaNumCtx(BASE, { model: MODEL })).toEqual({ model: MODEL, profileParameters: { num_ctx: 32768 } })
  })

  it('lets a Modelfile num_ctx win, and loads nothing to find it', async () => {
    const fake = server({ modelfile: 16384, serverDefault: 32768 })
    serve(fake)
    expect(await ensureOllamaWindow(BASE, MODEL)).toMatchObject({ window: 16384, source: 'modelfile' })
    expect(fake.calls).toEqual(['/api/show'])
  })

  it('never goes below 8,192: a server default of 4,096 is raised to it', async () => {
    serve(server({ serverDefault: 4096 }))
    expect(await ensureOllamaWindow(BASE, MODEL)).toMatchObject({ window: 8192, source: 'floor', serverFigure: 4096 })
    serve(server({ modelfile: 2048 }))
    clearOllamaWindowCache()
    expect(await ensureOllamaWindow(BASE, MODEL)).toMatchObject({ window: 8192, source: 'floor', serverFigure: 2048 })
  })

  it('never goes above the model\'s own maximum', async () => {
    serve(server({ serverDefault: 4096, maximum: 4096 }))
    expect(await ensureOllamaWindow(BASE, MODEL)).toMatchObject({ window: 4096, source: 'floor' })
  })

  it('falls back to 8,192 on a server too old to report the loaded window', async () => {
    serve(server({ loaded: 32768, reportsWindow: false }))
    expect(await ensureOllamaWindow(BASE, MODEL)).toMatchObject({ window: 8192, source: 'floor', serverFigure: null })
  })

  it('asks the server once for concurrent requests, and not again within the TTL', async () => {
    const fake = server({ loaded: 32768, serverDefault: 32768 })
    serve(fake)
    await Promise.all([fillOllamaNumCtx(BASE, { model: MODEL }), fillOllamaNumCtx(BASE, { model: MODEL }), ensureOllamaWindow(BASE, MODEL)])
    await ensureOllamaWindow(BASE, MODEL)
    expect(fake.calls).toEqual(['/api/show', '/api/generate', '/api/ps'])
  })

  it('reads a restarted server\'s new default once the model is found unloaded', async () => {
    const fake = server({ serverDefault: 32768 })
    serve(fake)
    const now = Date.now()
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now)
    await ensureOllamaWindow(BASE, MODEL)
    // The server is restarted with a larger default; the model is not loaded.
    fake.loaded = null
    fake.serverDefault = 65536
    clock.mockReturnValue(now + OLLAMA_WINDOW_TTL_MS + 1)
    expect(await ensureOllamaWindow(BASE, MODEL)).toMatchObject({ window: 65536, source: 'loaded' })
    clock.mockRestore()
  })

  it('keeps a window resting on the floor without loading the model again', async () => {
    const fake = server({ serverDefault: 4096 })
    serve(fake)
    const now = Date.now()
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now)
    await ensureOllamaWindow(BASE, MODEL)
    fake.loaded = null
    fake.calls.length = 0
    clock.mockReturnValue(now + OLLAMA_WINDOW_TTL_MS + 1)
    expect(await ensureOllamaWindow(BASE, MODEL)).toMatchObject({ window: 8192, source: 'floor' })
    expect(fake.calls).toEqual(['/api/show', '/api/ps'])
    clock.mockRestore()
  })

  it('sends 8,192, as before, when the server cannot be asked, and keeps the budget at or under it', async () => {
    const fake = server({ down: true })
    serve(fake)
    expect(await fillOllamaNumCtx(BASE, { model: MODEL, profileParameters: { temperature: 0.7 } }))
      .toEqual({ model: MODEL, profileParameters: { temperature: 0.7, num_ctx: 8192 } })
    expect(peekLearnedOllamaWindow(BASE, MODEL)).toBeNull()
    expect(resolveContextWindow('OLLAMA' as never, MODEL, { maxContext: null, baseUrl: BASE })).toBe(8192)
    // An unreachable server is left alone for a while.
    fake.calls.length = 0
    await fillOllamaNumCtx(BASE, { model: MODEL })
    expect(fake.calls).toEqual([])
  })

  it('leaves a request that names its window alone, and asks nothing', async () => {
    const fake = server({ loaded: 32768 })
    serve(fake)
    const params = { model: MODEL, profileParameters: { num_ctx: 65536 } }
    expect(await fillOllamaNumCtx(BASE, params)).toBe(params)
    expect(fake.calls).toEqual([])
  })

  it('a stated window still wins over the learned one', async () => {
    serve(server({ loaded: 32768, serverDefault: 32768 }))
    await ensureOllamaWindow(BASE, MODEL)
    expect(resolveContextWindow('OLLAMA' as never, MODEL, { maxContext: 16384, baseUrl: BASE })).toBe(16384)
    expect(resolveContextWindow('OLLAMA' as never, MODEL, { maxContext: 16384, parameters: { num_ctx: 4096 }, baseUrl: BASE })).toBe(4096)
  })

  it('treats a blank base URL, the default address and a trailing slash as one server', async () => {
    serve(server({ loaded: 32768, serverDefault: 32768 }))
    await ensureOllamaWindow(`${BASE}/`, MODEL)
    expect(peekLearnedOllamaWindow(null, MODEL)?.window).toBe(32768)
    expect(peekLearnedOllamaWindow(BASE, MODEL.toUpperCase())?.window).toBe(32768)
  })

  it('is put on the request at the provider door, for Ollama only', async () => {
    serve(server({ loaded: 32768, serverDefault: 32768 }))
    const sent: Array<{ profileParameters?: Record<string, unknown> }> = []
    const target = { sendMessage: jest.fn(async (params: never) => { sent.push(params); return { content: 'ok' } }) }
    const messages = [{ role: 'user', content: 'Good evening.' }]

    await withOutputCeiling('OLLAMA', BASE, target as never).sendMessage({ model: MODEL, messages } as never, '')
    expect(sent[0].profileParameters).toEqual({ num_ctx: 32768 })

    await withOutputCeiling('OLLAMA', BASE, target as never).sendMessage({ model: MODEL, messages, profileParameters: { num_ctx: 16384 } } as never, '')
    expect(sent[1].profileParameters).toEqual({ num_ctx: 16384 })

    await withOutputCeiling('LLAMACPP', 'http://localhost:8080', target as never).sendMessage({ model: MODEL, messages } as never, '')
    expect(sent[2].profileParameters).toBeUndefined()
  })
})
