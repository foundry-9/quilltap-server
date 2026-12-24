/**
 * The listener `server/main.ts` serves with (`createAppRequestListener` in
 * server/app.ts), on a real `http.Server` on 127.0.0.1 at an ephemeral port:
 * the Node bridge, the origin gate, the real router over the generated route
 * table and a real route module, and a stand-in for the pages handler
 * (docs/developer/features/v5-0-server.md §5.5, §6 V3).
 */

import http from 'node:http'
import type net from 'node:net'

import { createAppRequestListener } from '@/server/app'
import type { PagesHandler } from '@/server/http/pages'
import { SECURITY_HEADERS } from '@/server/http/security-headers'

const servePage = jest.fn<ReturnType<PagesHandler>, Parameters<PagesHandler>>(async (request) => {
  const { pathname, search } = new URL(request.url)
  return new Response(`<html><body>page ${pathname}${search}</body></html>`, {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'X-Frame-Options': 'DENY' },
  })
})

let pages: PagesHandler | null = null
let server: http.Server
let port: number

beforeAll(async () => {
  server = http.createServer(createAppRequestListener(() => pages))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as net.AddressInfo).port
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

beforeEach(() => {
  pages = servePage
  servePage.mockClear()
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
})

afterEach(() => {
  jest.restoreAllMocks()
})

interface Answer {
  status: number
  headers: http.IncomingHttpHeaders
  body: string
}

function get(path: string, headers: Record<string, string> = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path, agent: false, headers: { host: `localhost:${port}`, ...headers } },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }))
        res.on('error', reject)
      },
    )
    req.on('error', reject)
    req.end()
  })
}

describe('the server listener', () => {
  it('answers /api/health through the real router and route module, with the security headers', async () => {
    const res = await get('/api/health')
    // Start-up has not run in this process, so health reports it; either way
    // the answer is the route module's JSON, not a 404 or a page.
    expect([200, 409, 423, 503]).toContain(res.status)
    expect(res.headers['content-type']).toMatch(/^application\/json/)
    const body = JSON.parse(res.body) as { status: string; timestamp: string; uptime: number }
    expect(typeof body.status).toBe('string')
    expect(typeof body.uptime).toBe('number')
    for (const [name, value] of SECURITY_HEADERS) expect(res.headers[name.toLowerCase()]).toBe(value)
    expect(servePage).not.toHaveBeenCalled()
  })

  it('refuses a cross-site API request with the 403 before any route runs', async () => {
    const res = await get('/api/health', { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' })
    expect(res.status).toBe(403)
    expect(JSON.parse(res.body)).toEqual({ error: 'Forbidden', message: 'cross-site request (Sec-Fetch-Site: cross-site)' })
    expect(servePage).not.toHaveBeenCalled()
  })

  it('answers an unknown /api path with the router’s 404, not a page', async () => {
    const res = await get('/api/nope')
    expect(res.status).toBe(404)
    expect(JSON.parse(res.body)).toEqual({ error: 'Not found' })
    expect(servePage).not.toHaveBeenCalled()
  })

  it('hands a path outside /api/ to the pages, and adds the security headers they lack', async () => {
    const res = await get('/workspace?open=home')
    expect(servePage).toHaveBeenCalledTimes(1)
    expect(new URL(servePage.mock.calls[0][0].url).search).toBe('?open=home')
    expect(res.status).toBe(200)
    expect(res.body).toBe('<html><body>page /workspace?open=home</body></html>')
    // The page's own header wins; the rest are ours.
    expect(res.headers['x-frame-options']).toBe('DENY')
    for (const [name, value] of SECURITY_HEADERS) {
      if (name !== 'X-Frame-Options') expect(res.headers[name.toLowerCase()]).toBe(value)
    }
  })

  it('answers a page request that arrives before the pages are prepared with a 500', async () => {
    pages = null
    const res = await get('/workspace')
    expect(res.status).toBe(500)
    expect(JSON.parse(res.body)).toEqual({ error: 'Internal server error' })
  })
})
