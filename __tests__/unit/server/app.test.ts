/**
 * `handleRequest` (server/app.ts): the origin gate, the router or the pages
 * handler, security headers, compression, in that order
 * (docs/developer/features/v5-0-server.md §5.5).
 *
 * The gate's 403 and its 204 for an `/api` `OPTIONS` are compared with what
 * `proxy.ts` answers today for the same request, so the two cannot drift
 * while both exist.
 */

import { gunzipSync } from 'node:zlib'

import { compileRoutePattern } from '@/lib/api/contract/route-pattern'
import { proxy } from '@/proxy'
import { handleRequest, type PagesHandler } from '@/server/app'
import { createRouter, type RouteRow } from '@/server/http/router'
import { SECURITY_HEADERS } from '@/server/http/security-headers'

function row(pattern: string, mod: Record<string, unknown>): RouteRow {
  return { pattern, file: `app${pattern}/route.ts`, segments: compileRoutePattern(pattern), load: async () => mod }
}

const routeGet = jest.fn(async () => Response.json({ items: 'y'.repeat(3000) }))
const router = createRouter([
  row('/api/v1/things', { GET: routeGet }),
  row('/api/v1/broken', {
    GET: async () => {
      throw new Error('handler blew up')
    },
  }),
  row('/api/v1/own-policy', {
    GET: async () => new Response('x', { headers: { 'Content-Security-Policy': "default-src 'none'" } }),
  }),
])
const pages = jest.fn<ReturnType<PagesHandler>, Parameters<PagesHandler>>(async () =>
  new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } }),
)

function request(path: string, init: { method?: string; headers?: Record<string, string> } = {}): Request {
  return new Request(`http://localhost:3000${path}`, {
    method: init.method ?? 'GET',
    headers: { host: 'localhost:3000', ...init.headers },
  })
}

/**
 * What `proxy.ts` answers for the same request. It reads the method, the
 * headers and the parsed URL's path, so a request with those three stands in
 * for Next's own (this suite may not import `next/server`).
 */
async function viaProxy(path: string, init: { method?: string; headers?: Record<string, string> } = {}) {
  const url = `http://localhost:3000${path}`
  const nextLike = {
    method: init.method ?? 'GET',
    headers: new Headers({ host: 'localhost:3000', ...init.headers }),
    url,
    nextUrl: new URL(url),
  }
  const res = proxy(nextLike as unknown as Parameters<typeof proxy>[0])
  return { status: res.status, type: res.headers.get('content-type'), body: await res.text() }
}

beforeEach(() => {
  jest.clearAllMocks()
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
})

afterEach(() => {
  jest.restoreAllMocks()
})

describe('the origin gate', () => {
  const crossSite = { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }

  it('refuses a cross-site API request with the 403 proxy.ts sends', async () => {
    const res = await handleRequest(request('/api/v1/things', { headers: crossSite }), { pages, router })
    const expected = await viaProxy('/api/v1/things', { headers: crossSite })
    expect(expected.status).toBe(403)
    expect({ status: res.status, type: res.headers.get('content-type'), body: await res.text() }).toEqual(expected)
    expect(routeGet).not.toHaveBeenCalled()
  })

  it('refuses an unknown Host on a page as proxy.ts does', async () => {
    const headers = { host: 'rebound.example.com' }
    const res = await handleRequest(request('/salon', { headers }), { pages, router })
    const expected = await viaProxy('/salon', { headers })
    expect(expected.status).toBe(403)
    expect({ status: res.status, type: res.headers.get('content-type'), body: await res.text() }).toEqual(expected)
    expect(pages).not.toHaveBeenCalled()
  })

  it('answers an /api OPTIONS with the 204 proxy.ts sends', async () => {
    const res = await handleRequest(request('/api/v1/things', { method: 'OPTIONS' }), { pages, router })
    const expected = await viaProxy('/api/v1/things', { method: 'OPTIONS' })
    expect(expected).toEqual({ status: 204, type: null, body: '' })
    expect({ status: res.status, type: res.headers.get('content-type'), body: await res.text() }).toEqual(expected)
  })

  it('lets a page navigation from another site through, as proxy.ts does', async () => {
    const res = await handleRequest(request('/salon', { headers: crossSite }), { pages, router })
    expect(res.status).toBe(200)
    expect(pages).toHaveBeenCalledTimes(1)
  })
})

describe('routing', () => {
  it('sends /api/ paths to the router and everything else to pages', async () => {
    expect((await handleRequest(request('/api/v1/things'), { pages, router })).status).toBe(200)
    expect(routeGet).toHaveBeenCalledTimes(1)
    expect(pages).not.toHaveBeenCalled()
    await handleRequest(request('/api'), { pages, router })
    await handleRequest(request('/workspace'), { pages, router })
    expect(pages).toHaveBeenCalledTimes(2)
  })

  it('answers an unknown /api path with the real router’s 404, loading nothing', async () => {
    const res = await handleRequest(request('/api/v1/no-such-route-anywhere'), { pages })
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Not found' })
  })

  it('turns a throw into a 500 with the one error body, headers still set', async () => {
    const res = await handleRequest(request('/api/v1/broken'), { pages, router })
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'Internal server error' })
    expect(res.headers.get('x-frame-options')).toBe('SAMEORIGIN')
  })
})

describe('headers and compression', () => {
  it('sets every security header on a route’s answer, and on the gate’s', async () => {
    const answers = [
      await handleRequest(request('/api/v1/things'), { pages, router }),
      await handleRequest(request('/api/v1/things', { method: 'OPTIONS' }), { pages, router }),
    ]
    for (const res of answers) {
      for (const [name, value] of SECURITY_HEADERS) expect(res.headers.get(name)).toBe(value)
    }
  })

  it('keeps a policy the route set itself', async () => {
    const res = await handleRequest(request('/api/v1/own-policy'), { pages, router })
    expect(res.headers.get('content-security-policy')).toBe("default-src 'none'")
  })

  it('compresses a large JSON answer the client accepts gzip for', async () => {
    const res = await handleRequest(request('/api/v1/things', { headers: { 'accept-encoding': 'gzip, br' } }), {
      pages,
      router,
    })
    expect(res.headers.get('content-encoding')).toBe('gzip')
    const body = JSON.parse(gunzipSync(Buffer.from(await res.arrayBuffer())).toString('utf8'))
    expect(body).toEqual({ items: 'y'.repeat(3000) })
  })
})
