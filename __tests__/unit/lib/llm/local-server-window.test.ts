/**
 * The window of a llama.cpp profile that states no Max Context is the one its
 * server reports (#993), not the plugin's provider-wide 8,192. Runs the
 * bundled llama.cpp plugin's own catalog against a mocked server.
 *
 * @jest-environment node
 */

const mockFindApiKeyById = jest.fn()
jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: () => ({ connections: { findApiKeyById: (id: string) => mockFindApiKeyById(id) } }),
}))

import {
  calculateMaxAvailable,
  describeContextWindow,
  isContextWindowKnown,
  learnContextWindow,
  resolveContextWindow,
} from '@/lib/llm/model-context-data'
import { clearLocalServerWindowCache, windowIsInServerCatalog } from '@/lib/llm/local-server-window'
import { clearModelCatalogCache } from '@/lib/llm/model-catalog'
import {
  clearOutputCeilingCache,
  LOCAL_FAILED_LOOKUP_RETRY_MS,
  LOCAL_LEARNED_LIMITS_TTL_MS,
} from '@/lib/llm/output-ceiling'
import { initializeProviderRegistry, providerRegistry } from '@/lib/plugins/provider-registry'
import { connectionProfileKind } from '@/lib/profiles/routes/descriptors'
import type { ConnectionProfile } from '@/lib/schemas/types'
import { scanBundledLocalProviders } from '../../../helpers/bundled-local-providers'
import { loadBundledProviderPlugins } from '../../../helpers/bundled-provider-plugins'

const MODEL = 'example-9b'
const profile = { baseUrl: 'http://127.0.0.1:59998', maxContext: null, apiKeyId: null }

const learn = (over: object = {}, model = MODEL) => learnContextWindow('LLAMA_CPP', model, { ...profile, ...over })
const resolve = (over: object = {}, model = MODEL) => resolveContextWindow('LLAMA_CPP', model, { ...profile, ...over })
const known = (over: object = {}) => isContextWindowKnown('LLAMA_CPP', MODEL, { ...profile, ...over })
const source = (over: object = {}) => describeContextWindow('LLAMA_CPP', MODEL, { ...profile, ...over }).source

const realFetch = global.fetch
const mockFetch = jest.fn()

interface Served { props: object; models: object[] }
/** A llama-server started with one model and this `--ctx-size`; the model was trained for far more. */
const single = (nCtx: number, id = MODEL): Served => ({
  props: { default_generation_settings: { n_ctx: nCtx } },
  models: [{ id, meta: { n_ctx_train: 1048576 } }],
})
/** A router; `nCtx` is absent while it has the model unloaded. */
const router = (nCtx?: number): Served => ({
  props: { role: 'router' },
  models: [{ id: MODEL, ...(nCtx ? { meta: { n_ctx: nCtx } } : {}) }],
})
/** Null is a server that does not answer. */
function serve(served: Served | null) {
  mockFetch.mockImplementation(async (url: unknown) => {
    if (!served) throw new Error('fetch failed')
    const body = new URL(String(url)).pathname.endsWith('/props') ? served.props : { data: served.models }
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
}

let clock = 1_800_000_000_000
const wait = (ms: number) => { clock += ms + 1 }

beforeAll(async () => {
  scanBundledLocalProviders()
  await providerRegistry.initialize(loadBundledProviderPlugins().providers)
})

beforeEach(() => {
  clearLocalServerWindowCache()
  clearOutputCeilingCache()
  clearModelCatalogCache()
  mockFindApiKeyById.mockReset()
  mockFetch.mockReset()
  global.fetch = mockFetch as never
  jest.spyOn(Date, 'now').mockImplementation(() => clock)
})

afterEach(() => {
  jest.restoreAllMocks()
  global.fetch = realFetch
})

afterAll(async () => { await providerRegistry.initialize([]) })

describe('a llama.cpp profile with no Max Context', () => {
  it('is budgeted at the window the server was started with, not 8,192 or the training maximum', async () => {
    serve(single(131072))
    expect(resolve()).toBe(8192)
    expect(known()).toBe(false)
    expect(source()).toBe('server-unasked')

    await learn()
    expect(resolve()).toBe(131072)
    expect(resolve({ maxContext: 0 })).toBe(131072)
    expect(known()).toBe(true)
    expect(source()).toBe('server-reported')
    expect(calculateMaxAvailable('LLAMA_CPP', MODEL, { ...profile }).maxContext).toBe(131072)
  })

  it('believes a server whose window is smaller than the default', async () => {
    serve(single(4096))
    await learn()
    expect(resolve()).toBe(4096)
    expect(known()).toBe(true)
  })

  it('outranks a table that knows the model by name', async () => {
    const llama = { props: { default_generation_settings: { n_ctx: 16384 } }, models: [{ id: 'llama3.1:8b' }] }
    serve(llama)
    expect(resolve({}, 'llama3.1:8b')).toBe(131072)
    await learn({}, 'llama3.1:8b')
    expect(resolve({}, 'llama3.1:8b')).toBe(16384)
  })

  it('keeps one server\'s figure apart from another\'s, and reads a trailing slash as the same server', async () => {
    serve(single(131072))
    await learn()
    expect(resolve({ baseUrl: `${profile.baseUrl}/` })).toBe(131072)
    expect(resolve({ baseUrl: 'http://127.0.0.1:59997' })).toBe(8192)
  })

  it('asks once while the answer is fresh, and notices a restart with another window', async () => {
    serve(single(131072))
    await learn()
    const calls = mockFetch.mock.calls.length
    await learn()
    expect(mockFetch).toHaveBeenCalledTimes(calls)

    serve(single(16384))
    wait(LOCAL_LEARNED_LIMITS_TTL_MS)
    await learn()
    expect(resolve()).toBe(16384)
  })

  it('sends the stored key to a server that wants one', async () => {
    mockFindApiKeyById.mockResolvedValue({ key_value: 'example-key' })
    serve(single(32768))
    await learn({ apiKeyId: 'key-1' })
    expect(mockFindApiKeyById).toHaveBeenCalledWith('key-1')
    expect(JSON.stringify(mockFetch.mock.calls.map(([, init]) => init))).toContain('Bearer example-key')
    expect(resolve()).toBe(32768)
  })
})

describe('a stated Max Context', () => {
  it('wins over the server, which is not asked', async () => {
    serve(single(131072))
    await learn({ maxContext: 16384 })
    expect(mockFetch).not.toHaveBeenCalled()
    await learn()
    expect(resolve({ maxContext: 16384 })).toBe(16384)
    expect(known({ maxContext: 16384 })).toBe(true)
    expect(source({ maxContext: 16384 })).toBe('max-context')
  })
})

describe('a server that does not say', () => {
  it('leaves the window unknown when it is down, and is asked again within a minute or so', async () => {
    serve(null)
    await learn()
    expect(resolve()).toBe(8192)
    expect(known()).toBe(false)

    serve(single(131072))
    wait(LOCAL_FAILED_LOOKUP_RETRY_MS)
    await learn()
    expect(resolve()).toBe(131072)
  })

  it('keeps the learned figure through an outage', async () => {
    serve(single(131072))
    await learn()
    serve(null)
    wait(LOCAL_LEARNED_LIMITS_TTL_MS)
    await learn()
    expect(resolve()).toBe(131072)
    expect(known()).toBe(true)
  })

  it('is unknown while a router has the model unloaded, and stands once it has been loaded', async () => {
    serve(router())
    await learn()
    expect(known()).toBe(false)

    serve(router(65536))
    wait(LOCAL_LEARNED_LIMITS_TTL_MS)
    await learn()
    expect(resolve()).toBe(65536)

    serve(router())
    wait(LOCAL_LEARNED_LIMITS_TTL_MS)
    await learn()
    expect(resolve()).toBe(65536)
  })

  it('does not throw when the key cannot be read', async () => {
    mockFindApiKeyById.mockRejectedValue(new Error('locked'))
    await expect(learn({ apiKeyId: 'key-1' })).resolves.toBeUndefined()
    expect(known()).toBe(false)
  })

  it('does not hold up a Stop', async () => {
    mockFetch.mockImplementation(() => new Promise(() => {}))
    const stop = new AbortController()
    const waiting = learnContextWindow('LLAMA_CPP', MODEL, profile, stop.signal)
    stop.abort()
    await waiting
    expect(known()).toBe(false)
  })
})

// #1079: a restart can bring another model, and the profile goes on naming the old one.
describe('a server that no longer lists the model', () => {
  beforeEach(async () => {
    serve(single(131072))
    await learn()
    expect(resolve()).toBe(131072)
    wait(LOCAL_LEARNED_LIMITS_TTL_MS)
  })

  it('is budgeted at the window of the model a single-model server was restarted with', async () => {
    serve(single(16384, 'other-4b'))
    await learn()
    expect(resolve()).toBe(16384)
    expect(source()).toBe('server-reported')

    // The new figure is the one that stands through an outage.
    serve(null)
    wait(LOCAL_LEARNED_LIMITS_TTL_MS)
    await learn()
    expect(resolve()).toBe(16384)
  })

  it('has the old window forgotten when the loaded model states none', async () => {
    serve({ props: {}, models: [{ id: 'other-4b' }] })
    await learn()
    expect(known()).toBe(false)
    expect(resolve()).toBe(8192)
  })

  it('has the old window forgotten when a router lists only other models', async () => {
    serve({
      props: { role: 'router' },
      models: [{ id: 'other-4b', meta: { n_ctx: 16384 } }, { id: 'other-7b', meta: { n_ctx: 32768 } }],
    })
    await learn()
    expect(known()).toBe(false)
    expect(resolve()).toBe(8192)
    expect(source()).toBe('server-unasked')
  })
})

describe('other providers', () => {
  it('are not asked: one with no catalog, a hosted one, and Ollama, which has its own asking', async () => {
    for (const provider of ['OPENAI_COMPATIBLE', 'NANOGPT', 'OPENROUTER', 'OLLAMA'] as const) {
      expect(windowIsInServerCatalog(provider)).toBe(false)
    }
    expect(windowIsInServerCatalog('LLAMA_CPP')).toBe(true)
    await learnContextWindow('OPENAI_COMPATIBLE', MODEL, profile)
    expect(mockFetch).not.toHaveBeenCalled()
    expect(isContextWindowKnown('OPENAI_COMPATIBLE', MODEL, profile)).toBe(true)
    expect(resolveContextWindow('OPENAI_COMPATIBLE', MODEL, profile)).toBe(8192)
  })
})

it('the profile form asks the server before it says what is in force', async () => {
  serve(single(131072))
  const saved = { ...profile, id: 'p', provider: 'LLAMA_CPP', modelName: MODEL, parameters: {} } as unknown as ConnectionProfile
  const action = connectionProfileKind.actions.item?.GET?.['context-window'] as unknown as
    (req: unknown, ctx: unknown, profile: ConnectionProfile) => Promise<Response>
  const body = await (await action(null, null, saved)).json()
  expect(body).toMatchObject({ contextWindow: 131072, source: 'server-reported' })
})

it('a plugin reload asks again, and the last figure stands meanwhile', async () => {
  serve(single(131072))
  await learn()
  serve(single(32768))
  await initializeProviderRegistry(loadBundledProviderPlugins().providers)
  expect(resolve()).toBe(131072)
  await learn()
  expect(resolve()).toBe(32768)
})
