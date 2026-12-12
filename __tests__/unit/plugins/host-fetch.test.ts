/**
 * @jest-environment node
 *
 * The `safeFetch` host service (refactor-4-17-first-party-plugins.md §5.9,
 * §7 Phase 7).
 *
 * - **The wire format.** The service travels under `__quilltap_safe_fetch`,
 *   pinned here as a literal: a new key, never a renamed one.
 * - **The plugin's door.** `/runtime`'s `hostFetch` calls the service the
 *   host (or the test host) provides, and outside a host rejects with
 *   `HOST_SERVICE_MISSING`.
 * - **The host's adapter.** `hostSafeFetch` hands a plugin's options to the
 *   host's `safeFetch`, never with `allowPrivate`, always asks for
 *   `Accept-Encoding: identity`, and rejects with the failure's code.
 */

jest.mock('@/lib/net/safe-fetch', () => {
  const actual = jest.requireActual('@/lib/net/safe-fetch')
  return { ...actual, safeFetch: jest.fn() }
})

import { readHostServices, withdrawHostServices, type HostFetch } from '@quilltap/plugin-sdk'
import { hostFetch } from '@quilltap/plugin-sdk/runtime'
import { createTestHost } from '@quilltap/plugin-sdk/testing'
import { safeFetch, SafeFetchError } from '@/lib/net/safe-fetch'
import { hostSafeFetch, provideHostServicesToPlugins } from '@/lib/plugins/host-services'
import { logger } from '@/lib/logger'

const SAFE_FETCH_KEY = '__quilltap_safe_fetch'
const globals = globalThis as unknown as Record<string, unknown>
const hostSafeFetchMock = safeFetch as unknown as jest.Mock

jest.spyOn(logger, 'debug').mockImplementation(() => {})

const answered = {
  url: 'https://example.com/final',
  status: 200,
  statusText: 'OK',
  ok: true,
  headers: new Headers({ 'content-type': 'text/plain' }),
  body: Buffer.from('hello'),
  truncated: false,
  redirected: true,
  text: () => 'hello',
  json: () => ({}),
}

afterEach(() => {
  withdrawHostServices()
  hostSafeFetchMock.mockReset()
})

async function codeOf(p: Promise<unknown>): Promise<unknown> {
  try {
    await p
  } catch (error) {
    expect(error).toBeInstanceOf(Error)
    return (error as { code?: unknown }).code
  }
  return 'NO_ERROR'
}

describe('safeFetch host service: wire format', () => {
  it('the host writes the service under its key, and the SDK reads it there', () => {
    provideHostServicesToPlugins()
    expect(globals[SAFE_FETCH_KEY]).toBe(hostSafeFetch)
    expect(readHostServices().safeFetch).toBe(hostSafeFetch)
  })

  it('reads a service any host wrote by hand under the key, and ignores a malformed one', () => {
    const service = jest.fn()
    globals[SAFE_FETCH_KEY] = service
    expect(readHostServices().safeFetch).toBe(service)
    globals[SAFE_FETCH_KEY] = 'not a function'
    expect(readHostServices().safeFetch).toBeUndefined()
  })

  it('withdrawing the services withdraws it', () => {
    provideHostServicesToPlugins()
    withdrawHostServices()
    expect(globals[SAFE_FETCH_KEY]).toBeUndefined()
  })
})

describe('hostFetch, the plugin’s door', () => {
  it('calls the test host’s safeFetch with the URL and options', async () => {
    const response = { ...answered, body: new Uint8Array([104, 105]) }
    const fake = jest.fn(async () => response)
    const host = createTestHost({ safeFetch: fake as unknown as HostFetch })
    const allowUrl = () => null

    await expect(hostFetch('https://example.com/', { maxBytes: 10, allowUrl })).resolves.toBe(response)
    expect(fake).toHaveBeenCalledWith('https://example.com/', { maxBytes: 10, allowUrl })
    host.withdraw()
  })

  it('rejects with HOST_SERVICE_MISSING outside a host', async () => {
    expect(await codeOf(hostFetch('https://example.com/', { maxBytes: 10 }))).toBe('HOST_SERVICE_MISSING')
  })

  it('rejects with HOST_SERVICE_MISSING under a test host given no safeFetch', async () => {
    const host = createTestHost()
    expect(await codeOf(hostFetch('https://example.com/', { maxBytes: 10 }))).toBe('HOST_SERVICE_MISSING')
    host.withdraw()
  })

  it('reaches the host’s adapter once the host has provided its services', async () => {
    provideHostServicesToPlugins()
    hostSafeFetchMock.mockResolvedValue(answered)
    const res = await hostFetch('https://example.com/', { maxBytes: 10 })
    expect(res.status).toBe(200)
    expect(hostSafeFetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('hostSafeFetch, the host’s adapter', () => {
  it('passes the plugin’s options through, without allowPrivate', async () => {
    hostSafeFetchMock.mockResolvedValue(answered)
    const signal = new AbortController().signal
    const allowUrl = () => null
    await hostSafeFetch('https://example.com/', {
      maxBytes: 100,
      method: 'POST',
      body: 'x',
      timeoutMs: 5000,
      signal,
      redirect: 'manual',
      maxRedirects: 2,
      allowUrl,
      overflow: 'truncate',
      schemes: ['https:'],
    })
    const [url, options] = hostSafeFetchMock.mock.calls[0]
    expect(url).toBe('https://example.com/')
    expect(options).toEqual({
      maxBytes: 100,
      method: 'POST',
      headers: { 'accept-encoding': 'identity' },
      body: 'x',
      timeoutMs: 5000,
      signal,
      redirect: 'manual',
      maxRedirects: 2,
      allowUrl,
      overflow: 'truncate',
      schemes: ['https:'],
    })
    expect(options).not.toHaveProperty('allowPrivate')
  })

  it('always asks for an unencoded body, whatever the plugin set', async () => {
    hostSafeFetchMock.mockResolvedValue(answered)
    await hostSafeFetch('https://example.com/', {
      maxBytes: 100,
      headers: { 'Accept-Encoding': 'gzip, br', 'X-Keep': '1' },
    })
    expect(hostSafeFetchMock.mock.calls[0][1].headers).toEqual({ 'X-Keep': '1', 'accept-encoding': 'identity' })
  })

  it('answers with the response’s fields', async () => {
    hostSafeFetchMock.mockResolvedValue({ ...answered, truncated: true })
    const res = await hostSafeFetch('https://example.com/', { maxBytes: 100 })
    expect(res).toEqual({
      url: 'https://example.com/final',
      status: 200,
      statusText: 'OK',
      ok: true,
      headers: answered.headers,
      body: answered.body,
      truncated: true,
      redirected: true,
    })
    expect(res.body).toBeInstanceOf(Uint8Array)
  })

  it.each(['BLOCKED_ADDRESS', 'TIMEOUT', 'TOO_LARGE', 'REFUSED', 'DNS_FAILED'] as const)(
    'rejects with the code of a %s failure and its message',
    async (code) => {
      hostSafeFetchMock.mockRejectedValue(new SafeFetchError(code, `failed: ${code}`))
      await expect(hostSafeFetch('https://example.com/', { maxBytes: 100 })).rejects.toMatchObject({
        code,
        message: `failed: ${code}`,
      })
    },
  )

  it('reports anything else that throws as NETWORK', async () => {
    hostSafeFetchMock.mockRejectedValue(new Error('socket hang up'))
    await expect(hostSafeFetch('https://example.com/', { maxBytes: 100 })).rejects.toMatchObject({
      code: 'NETWORK',
      message: 'socket hang up',
    })
  })
})
