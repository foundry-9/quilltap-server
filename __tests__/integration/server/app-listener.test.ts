/**
 * The listener `server/main.ts` serves with (`createAppRequestListener` in
 * server/app.ts), on a real `http.Server` on 127.0.0.1 at an ephemeral port:
 * the Node bridge, the origin gate, the real router over the generated route
 * table and a real route module, and the pages handler (server/http/pages.ts)
 * over a stand-in for Next's request handler
 * (docs/developer/features/v5-0-server.md §5.5, §6 V3).
 *
 * Next itself is not started: `pages.ts` is given a function with the shape of
 * Next's handler that writes to the Node response, as Next does.
 */

import http from 'node:http'
import type net from 'node:net'

import { createAppRequestListener } from '@/server/app'
import { createPagesHandler, type NextRequestHandler, type NodePagesHandler } from '@/server/http/pages'
import { SECURITY_HEADERS } from '@/server/http/security-headers'

const nextHandle = jest.fn<ReturnType<NextRequestHandler>, Parameters<NextRequestHandler>>(async (incoming, outgoing) => {
  outgoing.setHeader('X-Frame-Options', 'DENY')
  outgoing.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
  outgoing.end(`<html><body>page ${incoming.url}</body></html>`)
})

let pages: NodePagesHandler | null = null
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
  pages = createPagesHandler(nextHandle)
  nextHandle.mockClear()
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
    expect(nextHandle).not.toHaveBeenCalled()
  })

  it('refuses a cross-site API request with the 403 before any route runs', async () => {
    const res = await get('/api/health', { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' })
    expect(res.status).toBe(403)
    expect(JSON.parse(res.body)).toEqual({ error: 'Forbidden', message: 'cross-site request (Sec-Fetch-Site: cross-site)' })
    expect(nextHandle).not.toHaveBeenCalled()
  })

  it('answers an unknown /api path with the router’s 404, not a page', async () => {
    const res = await get('/api/nope')
    expect(res.status).toBe(404)
    expect(JSON.parse(res.body)).toEqual({ error: 'Not found' })
    expect(nextHandle).not.toHaveBeenCalled()
  })

  it('hands a path outside /api/ to Next on the Node response, with the security headers set first', async () => {
    const res = await get('/workspace?open=home')
    expect(nextHandle).toHaveBeenCalledTimes(1)
    expect(nextHandle.mock.calls[0][0].url).toBe('/workspace?open=home')
    expect(res.status).toBe(200)
    expect(res.body).toBe('<html><body>page /workspace?open=home</body></html>')
    // Next's own header wins; the rest are ours.
    expect(res.headers['x-frame-options']).toBe('DENY')
    for (const [name, value] of SECURITY_HEADERS) {
      if (name !== 'X-Frame-Options') expect(res.headers[name.toLowerCase()]).toBe(value)
    }
    // The bridge wrote nothing of its own over Next's answer.
    expect(res.headers['x-hono-already-sent']).toBeUndefined()
  })

  it('answers a page request that arrives before Next is prepared with a 500', async () => {
    pages = null
    const res = await get('/workspace')
    expect(res.status).toBe(500)
    expect(JSON.parse(res.body)).toEqual({ error: 'Internal server error' })
  })
})
