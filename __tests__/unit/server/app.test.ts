/**
 * `handleRequest` (server/app.ts): the origin gate, the router or the pages
 * handler, security headers, compression, in that order
 * (docs/developer/features/v5-0-server.md §5.5).
 *
 * The gate's 403 and its 204 for an `/api` `OPTIONS` are pinned to what
 * `proxy.ts` answered for the same request before V3 deleted it.
 */

import { gunzipSync } from 'node:zlib'

import { compileRoutePattern } from '@/lib/api/contract/route-pattern'
import { operationsOpenSince } from '@/lib/process/open-operations'
import { handleRequest } from '@/server/app'
import type { PagesHandler } from '@/server/http/pages'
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
 * The answer `proxy.ts` gave for a refused request until the 5.0 port's V3
 * deleted it: a 403 with this JSON body. Pinned so `handleRequest` keeps it.
 */
function proxyRefusal(reason: string) {
  return { status: 403, type: 'application/json', body: JSON.stringify({ error: 'Forbidden', message: reason }) }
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

  it('refuses a cross-site API request with the 403 proxy.ts sent', async () => {
    const res = await handleRequest(request('/api/v1/things', { headers: crossSite }), { pages, router })
    const expected = proxyRefusal('cross-site request (Sec-Fetch-Site: cross-site)')
    expect({ status: res.status, type: res.headers.get('content-type'), body: await res.text() }).toEqual(expected)
    expect(routeGet).not.toHaveBeenCalled()
  })

  it('refuses an unknown Host on a page as proxy.ts did', async () => {
    const headers = { host: 'rebound.example.com' }
    const res = await handleRequest(request('/salon', { headers }), { pages, router })
    const expected = proxyRefusal('host not allowed (rebound.example.com); add it to QUILLTAP_ALLOWED_HOSTS')
    expect({ status: res.status, type: res.headers.get('content-type'), body: await res.text() }).toEqual(expected)
    expect(pages).not.toHaveBeenCalled()
  })

  it.each(['/salon', '/api/v1/things'])('goes by the bind for an IP address in Host: %s', async (path) => {
    const saved = process.env.QUILLTAP_HOST
    const ask = () => handleRequest(request(path, { headers: { host: '192.168.1.20:3000' } }), { pages, router })
    try {
      process.env.QUILLTAP_HOST = '127.0.0.1'
      const res = await ask()
      const expected = proxyRefusal('host not allowed (192.168.1.20); add it to QUILLTAP_ALLOWED_HOSTS')
      expect({ status: res.status, type: res.headers.get('content-type'), body: await res.text() }).toEqual(expected)
      expect(pages).not.toHaveBeenCalled()
      expect(routeGet).not.toHaveBeenCalled()

      process.env.QUILLTAP_HOST = '0.0.0.0'
      expect((await ask()).status).toBe(200)
    } finally {
      if (saved === undefined) delete process.env.QUILLTAP_HOST
      else process.env.QUILLTAP_HOST = saved
    }
  })

  it('answers an /api OPTIONS with the 204 proxy.ts sent', async () => {
    const res = await handleRequest(request('/api/v1/things', { method: 'OPTIONS' }), { pages, router })
    const expected = { status: 204, type: null, body: '' }
    expect({ status: res.status, type: res.headers.get('content-type'), body: await res.text() }).toEqual(expected)
  })

  it('lets a page navigation from another site through, as proxy.ts did', async () => {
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

describe('the name of a request in a report of a held event loop', () => {
  const seen: string[][] = []
  const look = async () => {
    seen.push(operationsOpenSince(performance.now()))
    return Response.json({})
  }
  const looking = createRouter([row('/api/v1/things/[id]', { GET: look, POST: look })])

  beforeEach(() => { seen.length = 0 })

  it('is its method and route pattern, with no id and no query string', async () => {
    await handleRequest(request('/api/v1/things/abc-123?q=a+private+search'), { pages, router: looking })
    await handleRequest(request('/api/v1/things/abc-123', { method: 'POST' }), { pages, router: looking })
    expect(seen).toEqual([['GET /api/v1/things/[id]'], ['POST /api/v1/things/[id]']])
    expect(operationsOpenSince(performance.now())).toEqual([])
  })

  it('names no path when no route matches or the path does not decode', async () => {
    const answers: number[] = []
    const names: string[][] = []
    const spy = { ...looking, handle: (req: Request) => {
      names.push(operationsOpenSince(performance.now()))
      return looking.handle(req)
    } }
    for (const path of ['/api/v1/nothing/abc-123', '/api/v1/things/%E0%A4%A']) {
      answers.push((await handleRequest(request(path), { pages, router: spy })).status)
    }
    expect(answers).toEqual([404, 400])
    expect(names).toEqual([['GET /api (no such route)'], ['GET /api (no such route)']])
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
